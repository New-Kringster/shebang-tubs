package main

import (
	"errors"
	"fmt"
	"net"
	"os"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
)

// Direct paths. services names the machines this one may reach straight, and
// where the hub sees each of them (and their LAN addresses when the two share
// a public address). For each, this machine adds a WireGuard peer and tries
// the addresses in turn; the other machine does the same at the same moment,
// which opens a way through most NATs. Once a handshake gets through, the
// peer's address moves from the hub to the direct peer, so the traffic
// follows. When the peer stops answering, the address goes back to the hub,
// whose route to it never left. Over a direct path nothing is checked at the
// hub, so this machine's own filter (filter_linux.go) checks what comes in.

const (
	// How long one address is tried before the next.
	tryFor = 7 * time.Second
	// A direct peer that answers no probe for this long has gone.
	silentFor = 10 * time.Second
	// How often each side probes a direct peer.
	probeEvery = 2 * time.Second
	// The port probes go to; each machine's filter turns them away at once.
	probePort = 9
	// How long direct peers outlast losing touch with services.
	unconfirmedFor = 90 * time.Second
)

type pathState struct {
	peer directPeer
	// trying, direct or failed
	state string
	cand  int
	since time.Time
	// While failed: when to try again, and how many times it has failed in a row.
	retryAt time.Time
	fails   int
	// Whether the tunnel's peer is to be made anew before the next attempt.
	renew bool
	// When it last went direct, and when it was last probed.
	directAt time.Time
	probeAt  time.Time
}

type mesh struct {
	// One tick at a time, so an older tick's peers never land after a newer one's.
	tickMu    sync.Mutex
	mu        sync.Mutex
	peers     *peers
	hub       peerConf
	paths     map[string]*pathState
	keepalive int
	// What this program can do here: "direct" once its filter is in place.
	caps []string
	// This machine's own mesh address.
	self    string
	probers map[string]*prober
}

func newMesh(p *peers, hub peerConf, caps []string) *mesh {
	return &mesh{peers: p, hub: hub, paths: map[string]*pathState{}, caps: caps, probers: map[string]*prober{}}
}

// update takes a new config: the hub, and the direct peers this machine may have now.
func (m *mesh) update(cfg *Config, hub peerConf) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.hub = hub
	var want []directPeer
	if cfg.Direct != nil && m.directOn() {
		want = cfg.Direct.Peers
		m.keepalive = cfg.Direct.Keepalive
	}
	if m.keepalive <= 0 {
		m.keepalive = 5
	}
	now := time.Now()
	next := map[string]*pathState{}
	for _, p := range want {
		if p.PublicKey == "" || len(p.Endpoints) == 0 || p.PublicKey == hub.Key {
			continue
		}
		if cur, ok := m.paths[p.PublicKey]; ok {
			// New addresses for a machine not yet reached: start again with them.
			if cur.state != "direct" && strings.Join(cur.peer.Endpoints, ",") != strings.Join(p.Endpoints, ",") {
				cur.state, cur.cand, cur.since, cur.fails, cur.renew = "trying", 0, now, 0, true
			}
			cur.peer = p
			next[p.PublicKey] = cur
			continue
		}
		next[p.PublicKey] = &pathState{peer: p, state: "trying", since: now}
	}
	for k := range m.paths {
		if next[k] == nil {
			m.dropProber(k)
		}
	}
	m.paths = next
}

// dropPaths takes every direct peer away until the next config.
func (m *mesh) dropPaths() {
	m.mu.Lock()
	defer m.mu.Unlock()
	for k := range m.probers {
		m.dropProber(k)
	}
	m.paths = map[string]*pathState{}
}

func (m *mesh) hubKey() string {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.hub.Key
}

func (m *mesh) setAddress(a string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.self = a
}

func (m *mesh) address() string {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.self
}

func (m *mesh) canDirect() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.directOn()
}

func (m *mesh) directOn() bool {
	for _, c := range m.caps {
		if c == "direct" {
			return true
		}
	}
	return false
}

// setCaps changes what this program says it can do; without "direct", every direct peer goes.
func (m *mesh) setCaps(caps []string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.caps = caps
	if !m.directOn() {
		for k := range m.probers {
			m.dropProber(k)
		}
		m.paths = map[string]*pathState{}
	}
}

func (m *mesh) capList() []string {
	m.mu.Lock()
	defer m.mu.Unlock()
	return append([]string{}, m.caps...)
}

// retrySlot is when a failed path is tried again: on the wall clock's multiples of a
// period that doubles with each failure, so both machines try at the same moment.
func retrySlot(now time.Time, fails int) time.Time {
	period := 30 * time.Second << min(fails-1, 3)
	return now.Truncate(period).Add(period)
}

// tick moves each path along from what WireGuard and the probes say, then makes the tunnel's peers match.
func (m *mesh) tick() error {
	m.tickMu.Lock()
	defer m.tickMu.Unlock()
	st, _ := m.peers.dev.stats()
	m.mu.Lock()
	now := time.Now()
	var fresh []string
	try := func(p *pathState, key string) {
		p.state, p.since = "trying", now
		// A peer made anew has no session, so its keepalive starts a handshake: proof both ways.
		fresh = append(fresh, key)
	}
	for key, p := range m.paths {
		if p.renew {
			p.renew = false
			fresh = append(fresh, key)
			continue
		}
		s := st[key]
		// A handshake since this attempt started, from either side, means the path works.
		if p.state != "direct" && s.LastHandshake > 0 && s.LastHandshake >= p.since.Unix() {
			fmt.Printf("Direct to %s (%s).\n", p.peer.Name, firstOf(s.Endpoint, p.endpoint()))
			p.state, p.fails, p.directAt = "direct", 0, now
			continue
		}
		switch p.state {
		case "direct":
			// Each probe this machine sends is answered by the peer's filter; hearing from the
			// peer isn't enough, since a path can fail one way only.
			last := p.directAt
			if a := m.answered(key); a.After(last) {
				last = a
			}
			if now.Sub(last) > silentFor {
				debugf("%s: no answer since %s", p.peer.Name, last.Format("15:04:05"))
				p.fails++
				p.state, p.since, p.retryAt = "failed", now, retrySlot(now, p.fails)
				fmt.Printf("%s stopped answering directly; through the hub until it does.\n", p.peer.Name)
			}
		case "trying":
			if now.Sub(p.since) > tryFor {
				if p.cand+1 < len(p.peer.Endpoints) {
					p.cand++
					debugf("%s: nothing from %s, trying %s", p.peer.Name, p.peer.Endpoints[p.cand-1], p.endpoint())
					try(p, key)
				} else {
					p.fails++
					p.state, p.cand, p.since, p.retryAt = "failed", 0, now, retrySlot(now, p.fails)
					debugf("%s: no way through, again at %s", p.peer.Name, p.retryAt.Format("15:04:05"))
				}
			}
		case "failed":
			if !now.Before(p.retryAt) {
				p.cand = 0
				debugf("%s: trying again", p.peer.Name)
				try(p, key)
			}
		}
	}
	want := m.want()
	var probe []*prober
	for key, p := range m.paths {
		if p.state != "direct" {
			m.dropProber(key)
			continue
		}
		if now.Sub(p.probeAt) >= probeEvery {
			p.probeAt = now
			if pr := m.prober(key, p.peer.Address); pr != nil {
				probe = append(probe, pr)
			}
		}
	}
	m.mu.Unlock()
	m.peers.forget(fresh)
	err := m.peers.sync(want)
	for _, pr := range probe {
		pr.send()
	}
	return err
}

// A prober sends a direct peer one datagram every couple of seconds to the probe port, over the
// direct path. The peer's filter rejects it at once (filter_linux.go), and that rejection coming
// back, which the socket reads as "connection refused", proves the path works both ways.
type prober struct {
	conn     *net.UDPConn
	answered atomic.Int64
}

func (pr *prober) send() { _, _ = pr.conn.Write([]byte{0}) }

func (pr *prober) listen() {
	buf := make([]byte, 64)
	for {
		_, err := pr.conn.Read(buf)
		if errors.Is(err, syscall.ECONNREFUSED) {
			pr.answered.Store(time.Now().UnixNano())
			continue
		}
		if errors.Is(err, net.ErrClosed) {
			return
		}
		if err != nil {
			time.Sleep(100 * time.Millisecond)
		}
	}
}

// prober is the peer's prober, made on first use. Called with m.mu held.
func (m *mesh) prober(key, to string) *prober {
	if pr := m.probers[key]; pr != nil {
		return pr
	}
	src, dst := net.ParseIP(m.self), net.ParseIP(to)
	if src == nil || dst == nil {
		return nil
	}
	c, err := net.DialUDP("udp4", &net.UDPAddr{IP: src}, &net.UDPAddr{IP: dst, Port: probePort})
	if err != nil {
		return nil
	}
	pr := &prober{conn: c}
	go pr.listen()
	m.probers[key] = pr
	return pr
}

// dropProber closes the peer's prober, if it has one. Called with m.mu held.
func (m *mesh) dropProber(key string) {
	if pr := m.probers[key]; pr != nil {
		_ = pr.conn.Close()
		delete(m.probers, key)
	}
}

// answered is when the peer last answered a probe. Called with m.mu held.
func (m *mesh) answered(key string) time.Time {
	if pr := m.probers[key]; pr != nil {
		if n := pr.answered.Load(); n > 0 {
			return time.Unix(0, n)
		}
	}
	return time.Time{}
}

func (p *pathState) endpoint() string {
	if p.cand < len(p.peer.Endpoints) {
		return p.peer.Endpoints[p.cand]
	}
	return ""
}

func firstOf(a, b string) string {
	if a != "" {
		return a
	}
	return b
}

// want is the tunnel's peers as they should be now: the hub, carrying the whole
// account block, and each direct peer. A peer carries its machine's address
// only once direct; until then it keeps trying (keepalives start handshakes),
// and once failed it waits quietly, still able to answer the other side.
func (m *mesh) want() []peerConf {
	out := []peerConf{m.hub}
	keys := make([]string, 0, len(m.paths))
	for k := range m.paths {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		p := m.paths[k]
		c := peerConf{Key: k, Endpoint: p.endpoint(), Allowed: []string{}}
		switch p.state {
		case "direct":
			// Where WireGuard found the peer is left alone: it may have moved on from the address tried.
			c.Endpoint = ""
			c.Allowed = []string{p.peer.Address + "/32"}
			c.Keepalive = m.keepalive
		case "trying":
			c.Keepalive = m.keepalive
		}
		out = append(out, c)
	}
	return out
}

// report is this machine's side for services: where it listens, its LAN addresses and its direct peers.
func (m *mesh) report() report {
	st, port := m.peers.dev.stats()
	m.mu.Lock()
	defer m.mu.Unlock()
	r := report{ListenPort: port, LAN: lanAddresses(), Peers: []peerReport{}}
	for k, p := range m.paths {
		s := st[k]
		r.Peers = append(r.Peers, peerReport{PublicKey: k, State: p.state, Endpoint: firstOf(s.Endpoint, p.endpoint()), LastHandshake: s.LastHandshake, Rx: s.Rx, Tx: s.Tx})
	}
	sort.Slice(r.Peers, func(i, j int) bool { return r.Peers[i].PublicKey < r.Peers[j].PublicKey })
	return r
}

// directStatus is what `shebang-mesh status` shows of each direct peer.
type directStatus struct {
	Name     string `json:"name"`
	State    string `json:"state"`
	Endpoint string `json:"endpoint,omitempty"`
}

func (m *mesh) status() []directStatus {
	st, _ := m.peers.dev.stats()
	m.mu.Lock()
	defer m.mu.Unlock()
	out := []directStatus{}
	for k, p := range m.paths {
		out = append(out, directStatus{Name: p.peer.Name, State: p.state, Endpoint: firstOf(st[k].Endpoint, p.endpoint())})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}

// lanAddresses are this machine's private IPv4 addresses on real networks: where a
// neighbour behind the same router can reach it. Container, VPN and mesh interfaces are left out.
func lanAddresses() []string {
	skip := []string{"lo", "docker", "br-", "veth", "virbr", "cni", "flannel", "cali", "tailscale", "wg", "shm", "utun", "zt", "tun", "tap"}
	ifs, err := net.Interfaces()
	if err != nil {
		return nil
	}
	var out []string
	for _, i := range ifs {
		if i.Flags&net.FlagUp == 0 || i.Flags&net.FlagLoopback != 0 {
			continue
		}
		bad := false
		for _, p := range skip {
			if strings.HasPrefix(i.Name, p) {
				bad = true
			}
		}
		if bad {
			continue
		}
		addrs, _ := i.Addrs()
		for _, a := range addrs {
			n, ok := a.(*net.IPNet)
			if !ok || n.IP.To4() == nil || !n.IP.IsPrivate() {
				continue
			}
			out = append(out, n.IP.String())
		}
	}
	if len(out) > 8 {
		out = out[:8]
	}
	return out
}

// directWanted: SHEBANG_MESH_DIRECT=0 keeps every path through the hub.
func directWanted() bool { return os.Getenv("SHEBANG_MESH_DIRECT") != "0" }

// debugf prints what the direct paths are doing when SHEBANG_MESH_DEBUG=1.
func debugf(format string, a ...any) {
	if os.Getenv("SHEBANG_MESH_DEBUG") == "1" {
		fmt.Printf(time.Now().Format("15:04:05 ")+format+"\n", a...)
	}
}
