package main

import (
	"fmt"
	"os"
	"sync"

	"golang.zx2c4.com/wireguard/conn"
	"golang.zx2c4.com/wireguard/device"
)

// tunnel is this machine's WireGuard interface, however it's made: the
// kernel's WireGuard where there is one (Linux), otherwise wireguard-go on a
// TUN device. Its peers are the hub and the machines it reaches directly.
type tunnel interface {
	Name() string
	// Mode says which WireGuard runs it: "kernel" or "userspace".
	Mode() string
	// apply changes the peers named and removes those in removed, leaving the rest as they are.
	apply(privB64 string, changed []peerConf, removed []string) error
	// stats reads every peer by its public key, and the port WireGuard listens on.
	stats() (map[string]peerStat, int)
	Close()
}

// peers keeps a tunnel's peers as wanted, changing only what differs, so a
// direct peer coming or going never disturbs the hub's session.
type peers struct {
	mu   sync.Mutex
	dev  tunnel
	priv string
	have map[string]peerConf
}

func newPeers(dev tunnel, priv string) *peers {
	return &peers{dev: dev, priv: priv}
}

// forget takes peers out of the tunnel, so the next sync adds them anew.
func (p *peers) forget(keys []string) {
	if len(keys) == 0 {
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	var gone []string
	for _, k := range keys {
		if _, ok := p.have[k]; ok {
			gone = append(gone, k)
			delete(p.have, k)
		}
	}
	if len(gone) > 0 && p.have != nil {
		if err := p.dev.apply("", nil, gone); err != nil {
			p.have = nil
		}
	}
}

// sync makes the tunnel's peers exactly want.
func (p *peers) sync(want []peerConf) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	next := map[string]peerConf{}
	var changed []peerConf
	for _, w := range want {
		next[w.Key] = w
		if h, ok := p.have[w.Key]; !ok || !h.same(w) {
			changed = append(changed, w)
		}
	}
	var removed []string
	for k := range p.have {
		if _, ok := next[k]; !ok {
			removed = append(removed, k)
		}
	}
	if p.have != nil && len(changed) == 0 && len(removed) == 0 {
		return nil
	}
	for _, c := range changed {
		debugf("peer %.6s: endpoint %s allowed %v keepalive %d", c.Key, c.Endpoint, c.Allowed, c.Keepalive)
	}
	for _, k := range removed {
		debugf("peer %.6s: removed", k)
	}
	priv := ""
	if p.have == nil {
		priv = p.priv
	}
	if err := p.dev.apply(priv, changed, removed); err != nil {
		// Unknown state: next time, everything is written again.
		p.have = nil
		return err
	}
	p.have = next
	return nil
}

// userspaceTunnel is wireguard-go on a TUN device: it works everywhere, and
// costs a copy through this process for every packet.
type userspaceTunnel struct {
	dev  *device.Device
	name string
	up   bool
}

func newUserspaceTunnel(mtu int) (tunnel, error) {
	tdev, name, err := createTun(mtu)
	if err != nil {
		return nil, err
	}
	dev := device.NewDevice(tdev, conn.NewDefaultBind(), device.NewLogger(device.LogLevelError, "shebang-mesh: "))
	return &userspaceTunnel{dev: dev, name: name}, nil
}

func (t *userspaceTunnel) Name() string { return t.name }
func (t *userspaceTunnel) Mode() string { return "userspace" }
func (t *userspaceTunnel) apply(priv string, changed []peerConf, removed []string) error {
	if priv != "" {
		// A full rewrite: start from no peers.
		if err := t.dev.IpcSet("replace_peers=true\n"); err != nil {
			return err
		}
	}
	if err := ipcPeers(t.dev, priv, changed, removed); err != nil {
		return err
	}
	if !t.up {
		if err := t.dev.Up(); err != nil {
			return err
		}
		t.up = true
	}
	return nil
}
func (t *userspaceTunnel) stats() (map[string]peerStat, int) { return ipcStats(t.dev) }
func (t *userspaceTunnel) Close()                            { t.dev.Close() }

// openTunnel makes the interface: the kernel's WireGuard first, for the
// lowest latency, unless SHEBANG_MESH_USERSPACE=1 asks for wireguard-go.
func openTunnel(mtu int) (tunnel, error) {
	if os.Getenv("SHEBANG_MESH_USERSPACE") != "1" {
		t, err := newKernelTunnel(mtu)
		if err == nil {
			return t, nil
		}
		if err != errNoKernel {
			fmt.Fprintf(os.Stderr, "kernel WireGuard isn't available (%v); using wireguard-go\n", err)
		}
	}
	return newUserspaceTunnel(mtu)
}
