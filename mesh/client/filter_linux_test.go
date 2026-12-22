package main

import (
	"strings"
	"testing"
)

func TestDockerRepliesRequireSourceNATAndLocalDestination(t *testing.T) {
	const address = "100.96.18.1"
	rules := renderFilter("shm0", &Filter{Address: address})
	// An isolated node with no inbound allowances must accept replies to a
	// container while still rejecting new and previously allowed inbound flows.
	guard := "ip daddr != " + address + " drop"
	reply := "ct direction reply ct state established,related ct status snat ct reply ip daddr " + address + " accept"
	for _, line := range []string{guard, "ct state invalid drop", reply, "ct state new meta l4proto", "drop\n\t}"} {
		_, tail, found := strings.Cut(rules, line)
		if !found {
			t.Fatalf("missing or misplaced %q in %s", line, rules)
		}
		rules = tail
	}
}
