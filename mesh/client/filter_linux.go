package main

import (
	"encoding/json"
	"fmt"
	"os/exec"
	"sort"
	"strings"
	"sync"
)

// This machine's own filter, in nftables: what may come in over the mesh
// interface, made from the same allowances the hub enforces. Traffic through the
// hub has been checked there already; traffic straight from another machine is
// checked only here. Every packet is matched by who opened its connection and to
// which port, so a change (a rule gone, a network isolated) cuts open connections
// at once, as it does at the hub.

const filterTable = "shebang_mesh"

// filterReady says whether nftables is here to keep the filter; without it the
// machine stays on the hub, which checks everything.
func filterReady() bool {
	if _, err := exec.LookPath("nft"); err != nil {
		return false
	}
	return exec.Command("nft", "list", "tables").Run() == nil
}

func renderFilter(iface string, f *Filter) string {
	var b strings.Builder
	fmt.Fprintf(&b, "table inet %s {}\ndelete table inet %s\ntable inet %s {\n", filterTable, filterTable, filterTable)
	b.WriteString("\tset denied_ports {\n\t\ttype ipv4_addr . inet_proto . inet_service\n\t\tflags dynamic, timeout\n\t\ttimeout 10m\n\t\tsize 4096\n\t\tcounter\n\t}\n")
	b.WriteString("\tset denied_other {\n\t\ttype ipv4_addr . inet_proto\n\t\tflags dynamic, timeout\n\t\ttimeout 10m\n\t\tsize 4096\n\t\tcounter\n\t}\n")
	// Before Docker's and others' DNAT (priority -100), so a port published to a container is covered too.
	fmt.Fprintf(&b, "\tchain prerouting {\n\t\ttype filter hook prerouting priority -150; policy accept;\n\t\tiifname %q jump inbound\n\t}\n", iface)
	b.WriteString("\tchain inbound {\n")
	fmt.Fprintf(&b, "\t\tip daddr != %s drop\n", f.Address)
	b.WriteString("\t\tct state invalid drop\n")
	// Direct peers' probes (direct.go) go on to the probes chain, which answers them.
	fmt.Fprintf(&b, "\t\tudp dport %d accept\n", probePort)
	// The hub measures each machine's round-trip time; only the hub's peer may send from its address.
	if f.Hub != "" {
		fmt.Fprintf(&b, "\t\tip saddr %s accept\n", f.Hub)
	}
	// Replies to this machine's own connections.
	fmt.Fprintf(&b, "\t\tct original ip saddr %s accept\n", f.Address)
	// Docker's masquerade leaves the container address in conntrack's original
	// tuple. Only accept the return leg translated to this mesh address. Check
	// the original direction of inbound sessions against current policy below.
	fmt.Fprintf(&b, "\t\tct direction reply ct state established,related ct status snat ct reply ip daddr %s accept\n", f.Address)
	for _, in := range f.Inbound {
		if len(in.From) == 0 {
			continue
		}
		from := "{ " + strings.Join(in.From, ", ") + " }"
		for _, m := range portMatches(in.Ports) {
			sep := ""
			if m != "" {
				sep = " "
			}
			fmt.Fprintf(&b, "\t\tct original ip saddr %s%s%s accept\n", from, sep, m)
		}
	}
	b.WriteString("\t\tct state new meta l4proto { tcp, udp } update @denied_ports { ip saddr . meta l4proto . th dport }\n")
	b.WriteString("\t\tct state new meta l4proto != { tcp, udp } update @denied_other { ip saddr . meta l4proto }\n")
	b.WriteString("\t\tdrop\n\t}\n")
	// A probe is turned away at once, ahead of any other firewall here (which might drop it
	// silently), and the rejection is how the sender knows its path works. Nothing else gets
	// through on that port: a probe sent on elsewhere (a DNAT to a container) is dropped.
	// Only the probe itself, a UDP packet going the way its flow began: the rejection that
	// answers this machine's own probe is an ICMP error that conntrack ties to that same
	// flow, and turning it away would make every direct path look dead.
	fmt.Fprintf(&b, "\tchain probes {\n\t\ttype filter hook input priority -150; policy accept;\n\t\t%s reject\n\t}\n", probeMatch(iface))
	fmt.Fprintf(&b, "\tchain probes_on {\n\t\ttype filter hook forward priority -150; policy accept;\n\t\t%s drop\n\t}\n}\n", probeMatch(iface))
	return b.String()
}

// probeMatch: another machine's probe arriving here over the mesh.
func probeMatch(iface string) string {
	return fmt.Sprintf("iifname %q meta l4proto udp ct direction original ct original proto-dst %d", iface, probePort)
}

// portMatches mirrors the hub's: matches on the connection's original direction; "" for any.
func portMatches(specs []portSpec) []string {
	var tcp, udp []string
	icmp := false
	for _, s := range specs {
		r := fmt.Sprint(s.From)
		if s.To != s.From {
			r = fmt.Sprintf("%d-%d", s.From, s.To)
		}
		switch s.Proto {
		case "any":
			return []string{""}
		case "tcp":
			tcp = append(tcp, r)
		case "udp":
			udp = append(udp, r)
		case "tcpudp":
			tcp = append(tcp, r)
			udp = append(udp, r)
		case "icmp":
			icmp = true
		}
	}
	var out []string
	if len(tcp) > 0 {
		out = append(out, "ct protocol tcp ct original proto-dst { "+strings.Join(uniq(tcp), ", ")+" }")
	}
	if len(udp) > 0 {
		out = append(out, "ct protocol udp ct original proto-dst { "+strings.Join(uniq(udp), ", ")+" }")
	}
	if icmp {
		out = append(out, "ct protocol icmp")
	}
	return out
}

func uniq(xs []string) []string {
	seen := map[string]bool{}
	var out []string
	for _, x := range xs {
		if !seen[x] {
			seen[x] = true
			out = append(out, x)
		}
	}
	sort.Strings(out)
	return out
}

var filterMu sync.Mutex
var filterApplied string

// applyFilter puts the filter in place, replacing the last one in one step; unchanged, it does nothing.
func applyFilter(iface string, f *Filter) error {
	if f == nil || f.Address == "" {
		return fmt.Errorf("no filter in the config")
	}
	text := renderFilter(iface, f)
	filterMu.Lock()
	defer filterMu.Unlock()
	if text == filterApplied {
		return nil
	}
	cmd := exec.Command("nft", "-f", "-")
	cmd.Stdin = strings.NewReader(text)
	if out, err := cmd.CombinedOutput(); err != nil {
		filterApplied = ""
		return fmt.Errorf("nft: %s", strings.TrimSpace(string(out)))
	}
	filterApplied = text
	return nil
}

func removeFilter() {
	filterMu.Lock()
	defer filterMu.Unlock()
	_ = exec.Command("nft", "delete", "table", "inet", filterTable).Run()
	filterApplied = ""
	deniedSeen = map[string][2]int64{}
}

var deniedSeen = map[string][2]int64{}

// filterDenied reads what the filter stopped since the last call, from its sets' counters.
func filterDenied(self string) []denied {
	filterMu.Lock()
	defer filterMu.Unlock()
	if filterApplied == "" {
		return nil
	}
	var out []denied
	seen := map[string]bool{}
	for _, set := range []string{"denied_ports", "denied_other"} {
		raw, err := exec.Command("nft", "-j", "list", "set", "inet", filterTable, set).Output()
		if err != nil {
			continue
		}
		var doc struct {
			Nftables []struct {
				Set *struct {
					Elem []struct {
						Elem struct {
							Val struct {
								Concat []any `json:"concat"`
							} `json:"val"`
							Counter struct {
								Packets int64 `json:"packets"`
								Bytes   int64 `json:"bytes"`
							} `json:"counter"`
						} `json:"elem"`
					} `json:"elem"`
				} `json:"set"`
			} `json:"nftables"`
		}
		if json.Unmarshal(raw, &doc) != nil {
			continue
		}
		for _, x := range doc.Nftables {
			if x.Set == nil {
				continue
			}
			for _, e := range x.Set.Elem {
				v := e.Elem.Val.Concat
				if len(v) < 2 {
					continue
				}
				key := fmt.Sprint(v...)
				seen[key] = true
				c := e.Elem.Counter
				prev := deniedSeen[key]
				dp, db := c.Packets, c.Bytes
				if c.Packets >= prev[0] {
					dp, db = c.Packets-prev[0], c.Bytes-prev[1]
				}
				deniedSeen[key] = [2]int64{c.Packets, c.Bytes}
				if dp <= 0 {
					continue
				}
				d := denied{Src: fmt.Sprint(v[0]), Dst: self, Proto: fmt.Sprint(v[1]), Packets: dp, Bytes: db}
				if len(v) > 2 {
					if n, ok := v[2].(float64); ok {
						d.Dport = int(n)
					}
				}
				out = append(out, d)
			}
		}
	}
	for k := range deniedSeen {
		if !seen[k] {
			delete(deniedSeen, k)
		}
	}
	return out
}
