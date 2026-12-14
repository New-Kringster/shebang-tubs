package main

import (
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"net"
	"os"
	"strings"

	"golang.org/x/crypto/curve25519"
	"golang.zx2c4.com/wireguard/device"
)

// newKeyPair makes a WireGuard key pair; the private half never leaves this machine.
func newKeyPair() (priv, pub string, err error) {
	var k [32]byte
	if _, err = rand.Read(k[:]); err != nil {
		return
	}
	k[0] &= 248
	k[31] = (k[31] & 127) | 64
	p, err := curve25519.X25519(k[:], curve25519.Basepoint)
	if err != nil {
		return
	}
	return base64.StdEncoding.EncodeToString(k[:]), base64.StdEncoding.EncodeToString(p), nil
}

func keyHex(b64 string) (string, error) {
	b, err := base64.StdEncoding.DecodeString(b64)
	if err != nil || len(b) != 32 {
		return "", fmt.Errorf("not a WireGuard key")
	}
	return hex.EncodeToString(b), nil
}

// peerSpec is what the tunnel's one peer, the hub, looks like; a change means reconfiguring.
type peerSpec struct {
	key, endpoint, allowed string
	keepalive              int
}

func specOf(cfg *Config) (peerSpec, error) {
	addr, err := net.ResolveUDPAddr("udp4", hubEndpoint(cfg))
	if err != nil {
		return peerSpec{}, fmt.Errorf("can't find the hub %s: %w", hubEndpoint(cfg), err)
	}
	return peerSpec{cfg.Hub.PublicKey, addr.String(), strings.Join(cfg.Hub.AllowedIPs, ","), cfg.Keepalive}, nil
}

// configure gives the device its key and the hub as its only peer.
func configure(dev *device.Device, privB64 string, s peerSpec) error {
	priv, err := keyHex(privB64)
	if err != nil {
		return err
	}
	pub, err := keyHex(s.key)
	if err != nil {
		return fmt.Errorf("the hub's key: %w", err)
	}
	var b strings.Builder
	fmt.Fprintf(&b, "private_key=%s\nreplace_peers=true\npublic_key=%s\nendpoint=%s\npersistent_keepalive_interval=%d\nreplace_allowed_ips=true\n", priv, pub, s.endpoint, s.keepalive)
	for _, a := range strings.Split(s.allowed, ",") {
		if a != "" {
			fmt.Fprintf(&b, "allowed_ip=%s\n", a)
		}
	}
	return dev.IpcSet(b.String())
}

// peerConf is one WireGuard peer as this machine wants it: the hub, or a
// machine it reaches directly.
type peerConf struct {
	Key       string // base64
	Endpoint  string // ip:port; empty leaves it to the peer to reach us
	Allowed   []string
	Keepalive int
}

func (p peerConf) same(q peerConf) bool {
	return p.Key == q.Key && p.Endpoint == q.Endpoint && p.Keepalive == q.Keepalive && strings.Join(p.Allowed, ",") == strings.Join(q.Allowed, ",")
}

// peerStat is what WireGuard says about one peer.
type peerStat struct {
	Endpoint      string
	LastHandshake int64
	Rx, Tx        int64
}

// ipcPeers writes changes to wireguard-go's configuration without touching the
// peers left out, so the hub's session carries on while direct peers come and go.
func ipcPeers(dev *device.Device, privB64 string, changed []peerConf, removed []string) error {
	var b strings.Builder
	if privB64 != "" {
		priv, err := keyHex(privB64)
		if err != nil {
			return err
		}
		fmt.Fprintf(&b, "private_key=%s\n", priv)
	}
	for _, k := range removed {
		h, err := keyHex(k)
		if err != nil {
			continue
		}
		fmt.Fprintf(&b, "public_key=%s\nremove=true\n", h)
	}
	for _, p := range changed {
		h, err := keyHex(p.Key)
		if err != nil {
			return fmt.Errorf("peer key: %w", err)
		}
		fmt.Fprintf(&b, "public_key=%s\n", h)
		if p.Endpoint != "" {
			// An address that won't resolve leaves the peer where it was rather than failing the whole change.
			if ep, err := net.ResolveUDPAddr("udp4", p.Endpoint); err == nil {
				fmt.Fprintf(&b, "endpoint=%s\n", ep)
			}
		}
		fmt.Fprintf(&b, "persistent_keepalive_interval=%d\nreplace_allowed_ips=true\n", p.Keepalive)
		for _, a := range p.Allowed {
			fmt.Fprintf(&b, "allowed_ip=%s\n", a)
		}
	}
	if b.Len() == 0 {
		return nil
	}
	return dev.IpcSet(b.String())
}

// ipcStats reads every peer's state, and the port WireGuard listens on, from wireguard-go.
func ipcStats(dev *device.Device) (map[string]peerStat, int) {
	out := map[string]peerStat{}
	s, err := dev.IpcGet()
	if err != nil {
		return out, 0
	}
	port := 0
	var key string
	var cur peerStat
	flush := func() {
		if key != "" {
			out[key] = cur
		}
	}
	for _, l := range strings.Split(s, "\n") {
		k, v, ok := strings.Cut(l, "=")
		if !ok {
			continue
		}
		switch k {
		case "listen_port":
			fmt.Sscan(v, &port)
		case "public_key":
			flush()
			cur = peerStat{}
			key = ""
			if raw, err := hex.DecodeString(v); err == nil && len(raw) == 32 {
				key = base64.StdEncoding.EncodeToString(raw)
			}
		case "endpoint":
			cur.Endpoint = v
		case "last_handshake_time_sec":
			fmt.Sscan(v, &cur.LastHandshake)
		case "rx_bytes":
			fmt.Sscan(v, &cur.Rx)
		case "tx_bytes":
			fmt.Sscan(v, &cur.Tx)
		}
	}
	flush()
	return out, port
}

// hubPeer is the hub as a peer: it carries the whole account block, so whatever
// can't go direct goes through it.
func hubPeer(cfg *Config) (peerConf, error) {
	addr, err := net.ResolveUDPAddr("udp4", hubEndpoint(cfg))
	if err != nil {
		return peerConf{}, fmt.Errorf("can't find the hub %s: %w", hubEndpoint(cfg), err)
	}
	return peerConf{Key: cfg.Hub.PublicKey, Endpoint: addr.String(), Allowed: cfg.Hub.AllowedIPs, Keepalive: cfg.Keepalive}, nil
}

func splitList(s string) []string {
	var out []string
	for _, a := range strings.Split(s, ",") {
		if a = strings.TrimSpace(a); a != "" {
			out = append(out, a)
		}
	}
	return out
}

func itoa(n int) string { return fmt.Sprint(n) }

// hubEndpoint is where this machine reaches the hub: the hub's own address,
// unless SHEBANG_MESH_HUB_ENDPOINT says otherwise. A tubs instance that is its
// own mesh head sets it for its tubs, which sit on the same host as the hub
// and reach it over Docker's network rather than round the router.
func hubEndpoint(cfg *Config) string {
	if v := strings.TrimSpace(os.Getenv("SHEBANG_MESH_HUB_ENDPOINT")); v != "" {
		return v
	}
	return cfg.Hub.Endpoint
}
