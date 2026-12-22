package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"runtime"
	"strings"
	"time"
)

// Config is what services says about this machine: its address, the hub to
// send WireGuard to, and for an assist guest its session.
type Config struct {
	Etag  string `json:"etag"`
	Token string `json:"token,omitempty"`
	Node  struct {
		ID       string `json:"id"`
		Name     string `json:"name"`
		Kind     string `json:"kind"`
		Network  string `json:"network"`
		Address  string `json:"address"`
		Disabled bool   `json:"disabled"`
	} `json:"node"`
	Hub struct {
		PublicKey  string   `json:"publicKey"`
		Endpoint   string   `json:"endpoint"`
		Address    string   `json:"address"`
		AllowedIPs []string `json:"allowedIps"`
	} `json:"hub"`
	MTU         int         `json:"mtu"`
	Keepalive   int         `json:"keepalive"`
	PollSeconds int         `json:"pollSeconds"`
	Assist      *AssistInfo `json:"assist,omitempty"`
	Filter      *Filter     `json:"filter,omitempty"`
	Direct      *Direct     `json:"direct,omitempty"`
	DNS         *DNSInfo    `json:"dns,omitempty"`
}

// Filter is what may come in to this machine: it keeps it itself, for traffic
// that comes straight from another machine rather than through the hub.
type Filter struct {
	Address string `json:"address"`
	Hub     string `json:"hub"`
	Inbound []struct {
		From  []string   `json:"from"`
		Ports []portSpec `json:"ports"`
	} `json:"inbound"`
}

// portSpec: proto is tcp, udp, tcpudp, icmp or any; from-to is the port range.
type portSpec struct {
	Proto string `json:"proto"`
	From  int    `json:"from,omitempty"`
	To    int    `json:"to,omitempty"`
}

// Direct lists the machines this one may reach straight, and where to find them.
// Reason says why there are none: guest, off, enforced (its network sends
// everything through the hub) or client (this program can't).
type Direct struct {
	Reason    string       `json:"reason,omitempty"`
	Keepalive int          `json:"keepalive"`
	Peers     []directPeer `json:"peers"`
}

type directPeer struct {
	ID        string   `json:"id"`
	Name      string   `json:"name"`
	PublicKey string   `json:"publicKey"`
	Address   string   `json:"address"`
	Endpoints []string `json:"endpoints"`
}

type AssistInfo struct {
	Session   string   `json:"session"`
	State     string   `json:"state"`
	OwnerName string   `json:"ownerName"`
	Label     string   `json:"label"`
	SSHKeys   []string `json:"sshKeys"`
	Forwards  []struct {
		Port int    `json:"port"`
		Name string `json:"name"`
	} `json:"forwards"`
	ExpiresAt string `json:"expiresAt"`
}

// errRemoved: the machine is no longer on the hub (removed, left, or its session ended).
var errRemoved = errors.New("this machine is no longer on the mesh hub")

type apiError struct {
	Status  int
	Message string
}

func (e *apiError) Error() string { return e.Message }

var client = &http.Client{Timeout: 60 * time.Second}

func call(method, u, token string, body any, out any) error {
	var rd io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rd = bytes.NewReader(b)
	}
	req, err := http.NewRequest(method, u, rd)
	if err != nil {
		return err
	}
	req.Header.Set("user-agent", "shebang-mesh/"+version+" ("+runtime.GOOS+"/"+runtime.GOARCH+")")
	if body != nil {
		req.Header.Set("content-type", "application/json")
	}
	if token != "" {
		req.Header.Set("authorization", "Bearer "+token)
	}
	res, err := client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(res.Body, 4<<20))
	if res.StatusCode >= 300 {
		var e struct {
			Error  string `json:"error"`
			Reason string `json:"reason"`
		}
		_ = json.Unmarshal(data, &e)
		// A dashboard or proxy can return 401 or 410 during a restart.
		// Only the head's explicit node removal may erase an enrollment.
		if token != "" && res.StatusCode == http.StatusGone &&
			(e.Reason == "removed" || e.Error == errRemoved.Error()) {
			return errRemoved
		}
		if e.Error == "" {
			e.Error = fmt.Sprintf("services answered %d", res.StatusCode)
		}
		return &apiError{res.StatusCode, e.Error}
	}
	if out != nil {
		return json.Unmarshal(data, out)
	}
	return nil
}

func apiJoin(server, code, publicKey, hostKey string) (*Config, error) {
	host, _ := os.Hostname()
	var cfg Config
	err := call("POST", server+"/hub/v1/join", "", map[string]string{
		"code": code, "publicKey": publicKey, "hostname": host, "os": osName(), "hostKey": hostKey,
	}, &cfg)
	return &cfg, err
}

// apiPoll returns the machine's config, waiting up to wait seconds for it to change from etag.
// caps says what this program can do here ("direct"); nil leaves it unsaid.
func apiPoll(server, token, etag string, wait int, caps ...string) (*Config, error) {
	var cfg Config
	q := url.Values{"etag": {etag}, "wait": {fmt.Sprint(wait)}}
	if caps != nil {
		q.Set("caps", strings.Join(caps, ","))
	}
	err := call("GET", server+"/hub/v1/node?"+q.Encode(), token, nil, &cfg)
	return &cfg, err
}

// report is what a joined machine tells services every few seconds.
type report struct {
	ListenPort int          `json:"listenPort,omitempty"`
	LAN        []string     `json:"lan"`
	Peers      []peerReport `json:"peers"`
	Denied     []denied     `json:"denied,omitempty"`
}

type peerReport struct {
	PublicKey     string `json:"publicKey"`
	State         string `json:"state"`
	Endpoint      string `json:"endpoint,omitempty"`
	LastHandshake int64  `json:"lastHandshake"`
	Rx            int64  `json:"rx"`
	Tx            int64  `json:"tx"`
}

// denied is an attempt at this machine that its own filter stopped.
type denied struct {
	Src     string `json:"src"`
	Dst     string `json:"dst"`
	Proto   string `json:"proto"`
	Dport   int    `json:"dport,omitempty"`
	Packets int64  `json:"packets"`
	Bytes   int64  `json:"bytes"`
}

func apiReport(server, token string, r report) error {
	return call("POST", server+"/hub/v1/node/report", token, r, nil)
}

func apiLeave(server, token string) error {
	err := call("DELETE", server+"/hub/v1/node", token, nil, nil)
	if errors.Is(err, errRemoved) {
		return nil
	}
	return err
}

func apiEvent(server, token, typ, detail string) {
	_ = call("POST", server+"/hub/v1/node/events", token, map[string]string{"type": typ, "detail": detail}, nil)
}

func osName() string {
	switch runtime.GOOS {
	case "darwin":
		return "macOS"
	case "windows":
		return "Windows"
	case "linux":
		return "Linux"
	}
	return runtime.GOOS
}
