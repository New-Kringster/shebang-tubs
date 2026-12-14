package main

import (
	"errors"
	"net"
	"time"

	"golang.zx2c4.com/wireguard/wgctrl"
	"golang.zx2c4.com/wireguard/wgctrl/wgtypes"
)

var errNoKernel = errors.New("no kernel WireGuard on this system")

const kernelIface = "shm0"

// kernelTunnel is the Linux kernel's own WireGuard: packets never leave the
// kernel, so it adds the least delay and holds up under load. This process
// only configures it.
type kernelTunnel struct {
	c *wgctrl.Client
}

func newKernelTunnel(mtu int) (tunnel, error) {
	// A tunnel left behind by a run that crashed goes first.
	_ = run("ip", "link", "del", kernelIface)
	if err := run("ip", "link", "add", kernelIface, "type", "wireguard"); err != nil {
		return nil, err
	}
	c, err := wgctrl.New()
	if err == nil {
		err = run("ip", "link", "set", kernelIface, "mtu", itoa(mtu))
	}
	if err != nil {
		_ = run("ip", "link", "del", kernelIface)
		return nil, err
	}
	return &kernelTunnel{c: c}, nil
}

func (t *kernelTunnel) Name() string { return kernelIface }
func (t *kernelTunnel) Mode() string { return "kernel" }

func (t *kernelTunnel) apply(privB64 string, changed []peerConf, removed []string) error {
	var cfg wgtypes.Config
	if privB64 != "" {
		priv, err := wgtypes.ParseKey(privB64)
		if err != nil {
			return err
		}
		cfg.PrivateKey = &priv
		cfg.ReplacePeers = true
	}
	for _, k := range removed {
		pub, err := wgtypes.ParseKey(k)
		if err != nil {
			continue
		}
		cfg.Peers = append(cfg.Peers, wgtypes.PeerConfig{PublicKey: pub, Remove: true})
	}
	for _, p := range changed {
		pub, err := wgtypes.ParseKey(p.Key)
		if err != nil {
			return err
		}
		pc := wgtypes.PeerConfig{PublicKey: pub, ReplaceAllowedIPs: true, AllowedIPs: []net.IPNet{}}
		if p.Endpoint != "" {
			// An address that won't resolve leaves the peer where it was rather than holding up every other change.
			if ep, err := net.ResolveUDPAddr("udp4", p.Endpoint); err == nil {
				pc.Endpoint = ep
			}
		}
		ka := time.Duration(p.Keepalive) * time.Second
		pc.PersistentKeepaliveInterval = &ka
		for _, a := range p.Allowed {
			_, n, err := net.ParseCIDR(a)
			if err != nil {
				return err
			}
			pc.AllowedIPs = append(pc.AllowedIPs, *n)
		}
		cfg.Peers = append(cfg.Peers, pc)
	}
	return t.c.ConfigureDevice(kernelIface, cfg)
}

func (t *kernelTunnel) stats() (map[string]peerStat, int) {
	out := map[string]peerStat{}
	d, err := t.c.Device(kernelIface)
	if err != nil {
		return out, 0
	}
	for _, p := range d.Peers {
		s := peerStat{Rx: p.ReceiveBytes, Tx: p.TransmitBytes}
		if p.Endpoint != nil {
			s.Endpoint = p.Endpoint.String()
		}
		if !p.LastHandshakeTime.IsZero() {
			s.LastHandshake = p.LastHandshakeTime.Unix()
		}
		out[p.PublicKey.String()] = s
	}
	return out, d.ListenPort
}

func (t *kernelTunnel) Close() {
	_ = run("ip", "link", "del", kernelIface)
	_ = t.c.Close()
}

// dropInterface removes a kernel tunnel still standing after its process went away.
func dropInterface() { _ = run("ip", "link", "del", kernelIface) }
