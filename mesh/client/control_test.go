//go:build !windows

package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func enrolled(server string) *State {
	c := &Config{}
	c.Node.ID, c.Node.Name, c.Node.Network, c.Node.Address = "n_1", "laptop", "default", "100.80.16.2"
	return &State{Server: server, Token: "shebang_node_secret", PrivateKey: "private-secret", Config: c}
}

func listenHere(t *testing.T, st *State) (*control, func(method, body string) (int, string)) {
	t.Helper()
	dir := t.TempDir()
	if err := saveState(dir, st); err != nil {
		t.Fatal(err)
	}
	sock := filepath.Join(dir, "run", "control.sock")
	c, err := startControl(st, dir, sock)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(c.close)
	client := &http.Client{Transport: &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "unix", sock)
	}}}
	return c, func(method, body string) (int, string) {
		t.Helper()
		req, _ := http.NewRequest(method, "http://mesh/", strings.NewReader(body))
		res, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		b, _ := io.ReadAll(res.Body)
		return res.StatusCode, string(b)
	}
}

func TestControlTellsWhereTheTunnelGoesButNoSecrets(t *testing.T) {
	st := enrolled("https://head.example")
	st.Control = os.Getuid()
	c, call := listenHere(t, st)
	saveStatus(c.dir, Status{PID: os.Getpid(), Interface: "shm0", LastHandshake: 1234, UpdatedAt: time.Now().Unix()})
	code, body := call("GET", "")
	if code != 200 {
		t.Fatal(code, body)
	}
	for _, secret := range []string{"shebang_node_secret", "private-secret"} {
		if strings.Contains(body, secret) {
			t.Fatal("a secret left the service: " + body)
		}
	}
	var v controlView
	if err := json.Unmarshal([]byte(body), &v); err != nil {
		t.Fatal(err)
	}
	if !v.On || v.Server != "https://head.example" || v.Node.ID != "n_1" || v.Node.Network != "default" || v.Node.Address != "100.80.16.2" || v.LastHandshake != 1234 {
		t.Fatalf("%+v", v)
	}
}

func TestControlIgnoresWhatAnEarlierRunWrote(t *testing.T) {
	st := enrolled("https://head.example")
	c, call := listenHere(t, st)
	saveStatus(c.dir, Status{PID: os.Getpid() + 1, LastHandshake: 1234, UpdatedAt: time.Now().Unix()})
	if _, body := call("GET", ""); strings.Contains(body, "1234") {
		t.Fatal("another run's handshake counted: " + body)
	}
}

func TestControlIsForOnePersonOnly(t *testing.T) {
	st := enrolled("https://head.example")
	st.Control = os.Getuid()
	c, _ := listenHere(t, st)
	info, err := os.Stat(c.path)
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatal(info.Mode(), err)
	}
	if info, err = os.Stat(filepath.Dir(c.path)); err != nil || info.Mode().Perm() != 0o755 {
		t.Fatal(info.Mode(), err)
	}
}

func TestSwitchingIsKeptAndSaidOnce(t *testing.T) {
	st := enrolled("https://head.example")
	c, call := listenHere(t, st)
	for i := 0; i < 2; i++ {
		if code, body := call("PUT", `{"on":false}`); code != 200 || !strings.Contains(body, `"on":false`) {
			t.Fatal(code, body)
		}
	}
	saved, err := loadState(c.dir)
	if err != nil || !saved.Off || saved.Token != "shebang_node_secret" {
		t.Fatal("off was not kept, or the enrollment was lost", err)
	}
	select {
	case <-c.switched:
	case <-time.After(time.Second):
		t.Fatal("nobody was told")
	}
	select {
	case <-c.switched:
		t.Fatal("told twice")
	case <-time.After(50 * time.Millisecond):
	}
	if code, body := call("PUT", `{"on":true}`); code != 200 || !strings.Contains(body, `"on":true`) {
		t.Fatal(code, body)
	}
	if saved, _ = loadState(c.dir); saved.Off {
		t.Fatal("on was not kept")
	}
}

func TestControlOnlySwitches(t *testing.T) {
	st := enrolled("https://head.example")
	c, call := listenHere(t, st)
	for _, body := range []string{"", "{}", `{"on":"yes"}`, `{"server":"https://elsewhere.example"}`} {
		if code, _ := call("PUT", body); code != 400 {
			t.Fatal(body, code)
		}
	}
	for _, method := range []string{"POST", "DELETE", "PATCH"} {
		if code, _ := call(method, `{"on":false}`); code != 405 {
			t.Fatal(method, code)
		}
	}
	if saved, _ := loadState(c.dir); saved.Off || saved.Server != "https://head.example" {
		t.Fatal("something changed")
	}
}

func TestASwitchedOffTunnelWaitsUntilItIsSwitchedOn(t *testing.T) {
	st := enrolled("https://head.example")
	st.Off = true
	c, call := listenHere(t, st)
	done := make(chan struct{})
	go func() { c.untilOn(); close(done) }()
	select {
	case <-done:
		t.Fatal("went on while off")
	case <-time.After(50 * time.Millisecond):
	}
	call("PUT", `{"on":true}`)
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("still waiting")
	}
}

// Moving to another head: the new one has to accept this machine before the old one is told.
func TestJoiningAnotherHeadKeepsTheOldOneUntilItWorked(t *testing.T) {
	var calls []string
	head := func(name string, ok bool) *httptest.Server {
		s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			calls = append(calls, name+" "+r.Method+" "+r.URL.Path)
			if !ok {
				w.WriteHeader(400)
				_, _ = w.Write([]byte(`{"error":"used up"}`))
				return
			}
			_, _ = w.Write([]byte(`{"token":"new-token","node":{"id":"n_2","name":"laptop","network":"guests"}}`))
		}))
		t.Cleanup(s.Close)
		return s
	}
	old, refuses, next := head("old", true), head("refuses", false), head("next", true)
	dir := t.TempDir()
	st := enrolled(old.URL)
	st.Control = 501
	st.Off = true
	if err := saveState(dir, st); err != nil {
		t.Fatal(err)
	}
	if _, err := enroll(refuses.URL, "CODE", dir); err == nil || !strings.Contains(err.Error(), "used up") {
		t.Fatal("expected the head's own words", err)
	}
	if kept, _ := loadState(dir); kept.Token != "shebang_node_secret" || len(calls) != 1 {
		t.Fatal("a refused join changed something", calls)
	}
	now, err := enroll(next.URL, "CODE", dir)
	if err != nil {
		t.Fatal(err)
	}
	if now.Token != "new-token" || now.Control != 501 || now.Off || now.Config.Token != "" {
		t.Fatalf("%+v", now)
	}
	if want := "next POST /hub/v1/join,old DELETE /hub/v1/node"; strings.Join(calls[1:], ",") != want {
		t.Fatal(calls)
	}
}

// The tunnel to the old head still runs while this machine joins a new one. What it hears then is about the old one.
func TestTheOldTunnelLeavesTheNewHeadsStateAlone(t *testing.T) {
	st := enrolled("https://old.example")
	c, call := listenHere(t, st)
	moved := enrolled("https://new.example")
	moved.Token = "new-token"
	if err := saveState(c.dir, moved); err != nil {
		t.Fatal(err)
	}
	same := func(after string) {
		t.Helper()
		if saved, err := loadState(c.dir); err != nil || saved.Token != "new-token" || saved.Server != "https://new.example" || saved.Removed || saved.Off {
			t.Fatalf("%s: %+v %v", after, saved, err)
		}
	}
	c.keep(st, c.dir, st.Config)
	same("a change at the old head")
	if code, _ := call("PUT", `{"on":false}`); code != 500 {
		t.Fatal("switched a tunnel that is on its way out", code)
	}
	same("the switch")
	if err := markRemoved(c.dir, st.Token); !errors.Is(err, errMoved) {
		t.Fatal(err)
	}
	same("removed at the old head")
	if err := markRemoved(c.dir, "new-token"); err != nil {
		t.Fatal(err)
	}
	if saved, _ := loadState(c.dir); !saved.Removed || saved.Token != "" {
		t.Fatalf("%+v", saved)
	}
}
