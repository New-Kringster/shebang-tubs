package main

import (
	"net"
	"testing"

	"golang.org/x/net/dns/dnsmessage"
)

func query(t *testing.T, name string, typ dnsmessage.Type) []byte {
	t.Helper()
	b := dnsmessage.NewBuilder(nil, dnsmessage.Header{ID: 0x4242, RecursionDesired: true})
	_ = b.StartQuestions()
	if err := b.Question(dnsmessage.Question{Name: dnsmessage.MustNewName(name), Type: typ, Class: dnsmessage.ClassINET}); err != nil {
		t.Fatal(err)
	}
	q, err := b.Finish()
	if err != nil {
		t.Fatal(err)
	}
	return q
}

func parse(t *testing.T, out []byte) (dnsmessage.Header, []dnsmessage.Resource) {
	t.Helper()
	var m dnsmessage.Message
	if err := m.Unpack(out); err != nil {
		t.Fatal(err)
	}
	return m.Header, m.Answers
}

func testNames() *names {
	r := &names{}
	r.set(&DNSInfo{Domain: "mesh.internal", Also: []string{"tubs.internal"}, Records: []dnsRecord{{Name: "laptop", Address: "100.80.16.2"}, {Name: "wording-testtub", Address: "100.80.17.5"}}})
	return r
}

func TestNamesAnswersMachines(t *testing.T) {
	r := testNames()
	for _, name := range []string{"laptop.mesh.internal.", "LAPTOP.Mesh.Internal.", "laptop.tubs.internal."} {
		out, ok := r.answer(query(t, name, dnsmessage.TypeA))
		if !ok {
			t.Fatalf("%s: not answered here", name)
		}
		h, ans := parse(t, out)
		if h.ID != 0x4242 || !h.Response || !h.Authoritative || h.RCode != dnsmessage.RCodeSuccess || len(ans) != 1 {
			t.Fatalf("%s: header %+v, %d answers", name, h, len(ans))
		}
		if a := ans[0].Body.(*dnsmessage.AResource).A; net.IP(a[:]).String() != "100.80.16.2" {
			t.Fatalf("%s: answered %v", name, a)
		}
	}
}

func TestNamesUnknownAndOtherTypes(t *testing.T) {
	r := testNames()
	out, ok := r.answer(query(t, "nobody.mesh.internal.", dnsmessage.TypeA))
	if h, _ := parse(t, out); !ok || h.RCode != dnsmessage.RCodeNameError {
		t.Fatalf("unknown machine: ok %v, rcode %v", ok, h.RCode)
	}
	out, ok = r.answer(query(t, "a.laptop.mesh.internal.", dnsmessage.TypeA))
	if h, _ := parse(t, out); !ok || h.RCode != dnsmessage.RCodeNameError {
		t.Fatalf("a name under a machine: ok %v, rcode %v", ok, h.RCode)
	}
	// IPv6: the machine is there, with no IPv6 address (no answer, not an error).
	out, ok = r.answer(query(t, "laptop.mesh.internal.", dnsmessage.TypeAAAA))
	if h, ans := parse(t, out); !ok || h.RCode != dnsmessage.RCodeSuccess || len(ans) != 0 {
		t.Fatalf("AAAA: ok %v, rcode %v, %d answers", ok, h.RCode, len(ans))
	}
	out, ok = r.answer(query(t, "mesh.internal.", dnsmessage.TypeA))
	if h, ans := parse(t, out); !ok || h.RCode != dnsmessage.RCodeSuccess || len(ans) != 0 {
		t.Fatalf("the domain itself: ok %v, rcode %v, %d answers", ok, h.RCode, len(ans))
	}
}

func TestReverseNamesOnlyForKnownMeshAddresses(t *testing.T) {
	r := testNames()
	const address = "100.80.16.2"
	q := query(t, "2.16.80.100.in-addr.arpa.", dnsmessage.TypePTR)
	d := &DNSInfo{Domain: "mesh.internal", Records: []dnsRecord{
		{Name: "db", Address: address, Alias: true},
		{Name: "db-home", Address: address},
	}}
	r.set(d)
	h, ans := parse(t, r.resolve(q, false))
	if !h.Authoritative || len(ans) != 1 || ans[0].Body.(*dnsmessage.PTRResource).PTR.String() != "db-home.mesh.internal." {
		t.Fatalf("wrong canonical PTR: %+v %+v", h, ans)
	}
	if _, ok := r.answer(query(t, "9.16.80.100.in-addr.arpa.", dnsmessage.TypePTR)); ok {
		t.Fatal("answered for another address")
	}
	d.Records[0].Alias = false
	r.set(d)
	if _, ok := r.answer(q); ok {
		t.Fatal("guessed which record was the alias on a legacy head")
	}
	r.set(&DNSInfo{Domain: "mesh.internal"})
	if _, ok := r.answer(q); ok {
		t.Fatal("still answering after removal")
	}
}

func TestNamesPassesOnTheRest(t *testing.T) {
	r := testNames()
	for _, name := range []string{"example.com.", "db.", "xmesh.internal."} {
		if _, ok := r.answer(query(t, name, dnsmessage.TypeA)); ok {
			t.Fatalf("%s was answered here", name)
		}
	}
}

func TestNamesFollowServices(t *testing.T) {
	r := testNames()
	r.set(&DNSInfo{Domain: "mesh.internal", Records: []dnsRecord{{Name: "laptop", Address: "100.80.16.9"}}})
	out, _ := r.answer(query(t, "laptop.mesh.internal.", dnsmessage.TypeA))
	if _, ans := parse(t, out); len(ans) != 1 || net.IP(ans[0].Body.(*dnsmessage.AResource).A[:]).String() != "100.80.16.9" {
		t.Fatal("didn't take the new address")
	}
	if _, ok := r.answer(query(t, "laptop.tubs.internal.", dnsmessage.TypeA)); ok {
		t.Fatal("still answering a domain services dropped")
	}
}

func TestFailureIsAServfail(t *testing.T) {
	h, _ := parse(t, failure(query(t, "example.com.", dnsmessage.TypeA)))
	if !h.Response || h.RCode != dnsmessage.RCodeServerFailure || h.ID != 0x4242 || !h.RecursionDesired {
		t.Fatalf("%+v", h)
	}
}

// upstream: a stand-in for the resolver before, answering every query with rcode.
func upstream(t *testing.T, rcode dnsmessage.RCode) string {
	t.Helper()
	c, err := net.ListenPacket("udp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { c.Close() })
	go func() {
		buf := make([]byte, 512)
		for {
			n, from, err := c.ReadFrom(buf)
			if err != nil {
				return
			}
			out := failure(buf[:n])
			out[3] = 0x80 | byte(rcode)
			_, _ = c.WriteTo(out, from)
		}
	}()
	return c.LocalAddr().String()
}

func TestBareNamesAfterTheResolverBefore(t *testing.T) {
	r := testNames()
	r.upstream = []string{upstream(t, dnsmessage.RCodeNameError)}
	h, ans := parse(t, r.resolve(query(t, "laptop.", dnsmessage.TypeA), false))
	if h.RCode != dnsmessage.RCodeSuccess || len(ans) != 1 || net.IP(ans[0].Body.(*dnsmessage.AResource).A[:]).String() != "100.80.16.2" || ans[0].Header.Name.String() != "laptop." {
		t.Fatalf("bare machine name: %+v %+v", h, ans)
	}
	if h, _ := parse(t, r.resolve(query(t, "nobody.", dnsmessage.TypeA), false)); h.RCode != dnsmessage.RCodeNameError {
		t.Fatalf("bare unknown name: %v", h.RCode)
	}
	// Docker's resolver answers SERVFAIL for a bare name it doesn't know.
	r.upstream = []string{upstream(t, dnsmessage.RCodeServerFailure)}
	if _, ans := parse(t, r.resolve(query(t, "laptop.", dnsmessage.TypeA), false)); len(ans) != 1 {
		t.Fatal("bare machine name after a SERVFAIL")
	}
	// What the resolver before knows (a sibling service) comes first.
	r.upstream = []string{upstream(t, dnsmessage.RCodeSuccess)}
	if _, ans := parse(t, r.resolve(query(t, "laptop.", dnsmessage.TypeA), false)); len(ans) != 0 {
		t.Fatal("answered over the resolver before")
	}
}
