package main

// Names on the mesh: <machine>.mesh.internal for every machine of the account,
// answered by this program itself on 127.77.0.53, so a name works even when
// services or the hub is out of reach. Anything else goes on to the resolver
// the machine had before. How the machine is pointed here depends on where it
// runs (names_linux.go): a container's resolv.conf, or systemd-resolved for the
// mesh's domains only. SHEBANG_MESH_DNS=off leaves the machine's DNS alone.

import (
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"
	"net/netip"
	"os"
	"strings"
	"sync"
	"time"

	"golang.org/x/net/dns/dnsmessage"
)

// DNSInfo is what services says about names: the domains and the account's machines.
type DNSInfo struct {
	Domain  string      `json:"domain"`
	Also    []string    `json:"also,omitempty"`
	Records []dnsRecord `json:"records"`
}

type dnsRecord struct {
	Name    string `json:"name"`
	Address string `json:"address"`
	Alias   bool   `json:"alias,omitempty"`
}

// namesAddr: a loopback address of its own, so port 53 is free here even where
// something else answers on 127.0.0.1 or 127.0.0.53.
const namesAddr = "127.77.0.53"

const namesTTL = 30

type names struct {
	mu       sync.RWMutex
	zones    []string              // "mesh.internal", lower case, no trailing dot
	hosts    map[string]netip.Addr // "laptop" -> 100.80.16.2
	reverse  map[string]string     // Known mesh addresses only, by their PTR query name.
	upstream []string              // "127.0.0.11:53": where everything else goes
	udp      *net.UDPConn
	tcp      net.Listener
	undo     func()
	how      string
}

// nameService is the running one, for the exits that skip deferred calls.
var nameService *names

// startNames answers the mesh's names here and points the machine at them. It
// returns nil when names are off or this system has no way to use them.
func startNames(d *DNSInfo, iface, stateDir string) *names {
	mode := strings.ToLower(envOr("SHEBANG_MESH_DNS", "auto"))
	if mode == "off" || d == nil {
		return nil
	}
	r := &names{}
	r.set(d)
	udp, err := net.ListenUDP("udp", &net.UDPAddr{IP: net.ParseIP(namesAddr), Port: 53})
	if err != nil {
		fmt.Fprintf(os.Stderr, "names: couldn't listen on %s:53 (%v); machines are reachable by address only\n", namesAddr, err)
		return nil
	}
	tcp, err := net.Listen("tcp", net.JoinHostPort(namesAddr, "53"))
	if err != nil {
		udp.Close()
		fmt.Fprintf(os.Stderr, "names: couldn't listen on %s:53 (%v); machines are reachable by address only\n", namesAddr, err)
		return nil
	}
	r.udp, r.tcp = udp, tcp
	how, upstream, undo, err := pointDNS(mode, iface, stateDir, r.domains())
	if err != nil || how == "" {
		if err != nil {
			fmt.Fprintf(os.Stderr, "names: %v; machines are reachable by address only\n", err)
		}
		udp.Close()
		tcp.Close()
		return nil
	}
	r.mu.Lock()
	r.upstream, r.undo, r.how = upstream, undo, how
	r.mu.Unlock()
	go r.serveUDP()
	go r.serveTCP()
	nameService = r
	return r
}

// set takes the latest names from services.
func (r *names) set(d *DNSInfo) {
	if r == nil || d == nil {
		return
	}
	zones := []string{}
	for _, z := range append([]string{d.Domain}, d.Also...) {
		if z = strings.Trim(strings.ToLower(z), "."); z != "" {
			zones = append(zones, z)
		}
	}
	hosts := map[string]netip.Addr{}
	reverse := map[string]string{}
	for _, rec := range d.Records {
		if a, err := netip.ParseAddr(rec.Address); err == nil && a.Is4() {
			label := strings.ToLower(rec.Name)
			hosts[label] = a
			if !rec.Alias && len(zones) != 0 {
				ip := a.As4()
				key := fmt.Sprintf("%d.%d.%d.%d.in-addr.arpa", ip[3], ip[2], ip[1], ip[0])
				// Older heads don't label aliases. Avoid choosing between ambiguous names.
				if _, duplicate := reverse[key]; duplicate {
					reverse[key] = ""
				} else {
					reverse[key] = label + "." + zones[0] + "."
				}
			}
		}
	}
	r.mu.Lock()
	r.zones, r.hosts, r.reverse = zones, hosts, reverse
	r.mu.Unlock()
}

func (r *names) domains() []string {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return append([]string(nil), r.zones...)
}

// close puts the machine's DNS back as it was.
func (r *names) close() {
	if r == nil {
		return
	}
	r.mu.Lock()
	undo := r.undo
	r.undo = nil
	r.mu.Unlock()
	if undo != nil {
		undo()
	}
	r.udp.Close()
	r.tcp.Close()
}

// answer answers a query for the mesh's domains; ok is false for anything else.
func (r *names) answer(q []byte) (resp []byte, ok bool) {
	return r.answerAs(q, "")
}

// answerAs answers q, looking up `as` instead of the name asked when it is given.
func (r *names) answerAs(q []byte, as string) (resp []byte, ok bool) {
	var p dnsmessage.Parser
	h, err := p.Start(q)
	if err != nil || h.Response || h.OpCode != 0 {
		return nil, false
	}
	qs, err := p.AllQuestions()
	if err != nil || len(qs) != 1 {
		return nil, false
	}
	question := qs[0]
	name := strings.TrimSuffix(strings.ToLower(question.Name.String()), ".")
	if as != "" {
		name = as
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	zone := ""
	for _, z := range r.zones {
		if name == z || strings.HasSuffix(name, "."+z) {
			zone = z
			break
		}
	}
	ptr := r.reverse[name]
	if zone == "" && (ptr == "" || question.Type != dnsmessage.TypePTR || question.Class != dnsmessage.ClassINET) {
		return nil, false
	}
	rh := dnsmessage.Header{ID: h.ID, Response: true, Authoritative: true, RecursionDesired: h.RecursionDesired, RecursionAvailable: true}
	label := strings.TrimSuffix(strings.TrimSuffix(name, zone), ".")
	addr, found := r.hosts[label]
	switch {
	case label == "" || ptr != "":
		// The domain itself: there, with nothing to give.
	case strings.Contains(label, ".") || !found:
		rh.RCode = dnsmessage.RCodeNameError
	}
	b := dnsmessage.NewBuilder(make([]byte, 0, 512), rh)
	b.EnableCompression()
	_ = b.StartQuestions()
	_ = b.Question(question)
	_ = b.StartAnswers()
	if ptr != "" {
		target, err := dnsmessage.NewName(ptr)
		if err != nil {
			return nil, false
		}
		_ = b.PTRResource(dnsmessage.ResourceHeader{Name: question.Name, Class: dnsmessage.ClassINET, TTL: namesTTL}, dnsmessage.PTRResource{PTR: target})
	}
	if found && label != "" && (question.Type == dnsmessage.TypeA || question.Type == dnsmessage.TypeALL) && question.Class == dnsmessage.ClassINET {
		_ = b.AResource(dnsmessage.ResourceHeader{Name: question.Name, Class: dnsmessage.ClassINET, TTL: namesTTL}, dnsmessage.AResource{A: addr.As4()})
	}
	out, err := b.Finish()
	if err != nil {
		return nil, false
	}
	return out, true
}

// failure: SERVFAIL for a query nothing could answer.
func failure(q []byte) []byte {
	if len(q) < 12 {
		return nil
	}
	out := append([]byte(nil), q...)
	out[2] = 0x80 | q[2]&0x79 // a response, same opcode and RD
	out[3] = 0x80 | byte(dnsmessage.RCodeServerFailure)
	return out
}

func (r *names) upstreams() []string {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return append([]string(nil), r.upstream...)
}

func (r *names) resolve(q []byte, tcp bool) []byte {
	if out, ok := r.answer(q); ok {
		return out
	}
	for _, up := range r.upstreams() {
		var out []byte
		var err error
		if tcp {
			out, err = forwardTCP(up, q)
		} else {
			out, err = forwardUDP(up, q)
		}
		if err == nil {
			// A bare name the resolver before can't answer may be a machine's: the
			// machine's own names (a container's siblings) come first. musl never
			// tries search domains under Docker's ndots:0, so this is what makes
			// "laptop" work there. Docker says SERVFAIL for a bare name it doesn't
			// know (the host's resolver won't look one up), others NXDOMAIN.
			if len(out) >= 4 && bareFallback(dnsmessage.RCode(out[3]&0x0f)) {
				if bare, ok := r.answerBare(q); ok {
					return bare
				}
			}
			return out
		}
	}
	if bare, ok := r.answerBare(q); ok {
		return bare
	}
	return failure(q)
}

func bareFallback(rc dnsmessage.RCode) bool {
	return rc == dnsmessage.RCodeNameError || rc == dnsmessage.RCodeServerFailure || rc == dnsmessage.RCodeRefused
}

// answerBare answers a one-label name that is one of the account's machines.
func (r *names) answerBare(q []byte) ([]byte, bool) {
	var p dnsmessage.Parser
	if _, err := p.Start(q); err != nil {
		return nil, false
	}
	question, err := p.Question()
	if err != nil {
		return nil, false
	}
	label := strings.TrimSuffix(strings.ToLower(question.Name.String()), ".")
	if label == "" || strings.Contains(label, ".") {
		return nil, false
	}
	r.mu.RLock()
	_, found := r.hosts[label]
	zone := ""
	if len(r.zones) > 0 {
		zone = r.zones[0]
	}
	r.mu.RUnlock()
	if !found || zone == "" {
		return nil, false
	}
	// Answered as if asked for <label>.<domain>, under the name it was asked by.
	return r.answerAs(q, label+"."+zone)
}

func (r *names) serveUDP() {
	buf := make([]byte, 65535)
	for {
		n, from, err := r.udp.ReadFromUDPAddrPort(buf)
		if err != nil {
			if errors.Is(err, net.ErrClosed) {
				return
			}
			continue
		}
		q := append([]byte(nil), buf[:n]...)
		go func() {
			if out := r.resolve(q, false); out != nil {
				_, _ = r.udp.WriteToUDPAddrPort(out, from)
			}
		}()
	}
}

func (r *names) serveTCP() {
	for {
		c, err := r.tcp.Accept()
		if err != nil {
			if errors.Is(err, net.ErrClosed) {
				return
			}
			continue
		}
		go func() {
			defer c.Close()
			for {
				_ = c.SetDeadline(time.Now().Add(10 * time.Second))
				q, err := readTCPMessage(c)
				if err != nil {
					return
				}
				out := r.resolve(q, true)
				if out == nil || writeTCPMessage(c, out) != nil {
					return
				}
			}
		}()
	}
}

func forwardUDP(up string, q []byte) ([]byte, error) {
	c, err := net.DialTimeout("udp", up, 2*time.Second)
	if err != nil {
		return nil, err
	}
	defer c.Close()
	_ = c.SetDeadline(time.Now().Add(4 * time.Second))
	if _, err := c.Write(q); err != nil {
		return nil, err
	}
	buf := make([]byte, 65535)
	for {
		n, err := c.Read(buf)
		if err != nil {
			return nil, err
		}
		// Only the answer to this query (same ID).
		if n >= 2 && buf[0] == q[0] && buf[1] == q[1] {
			return buf[:n], nil
		}
	}
}

func forwardTCP(up string, q []byte) ([]byte, error) {
	c, err := net.DialTimeout("tcp", up, 2*time.Second)
	if err != nil {
		return nil, err
	}
	defer c.Close()
	_ = c.SetDeadline(time.Now().Add(6 * time.Second))
	if err := writeTCPMessage(c, q); err != nil {
		return nil, err
	}
	return readTCPMessage(c)
}

func readTCPMessage(c io.Reader) ([]byte, error) {
	var l [2]byte
	if _, err := io.ReadFull(c, l[:]); err != nil {
		return nil, err
	}
	msg := make([]byte, binary.BigEndian.Uint16(l[:]))
	if _, err := io.ReadFull(c, msg); err != nil {
		return nil, err
	}
	return msg, nil
}

func writeTCPMessage(c io.Writer, msg []byte) error {
	out := make([]byte, 2+len(msg))
	binary.BigEndian.PutUint16(out, uint16(len(msg)))
	copy(out[2:], msg)
	_, err := c.Write(out)
	return err
}
