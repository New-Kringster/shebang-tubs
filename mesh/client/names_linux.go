package main

import (
	"bufio"
	"errors"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

const resolvConf = "/etc/resolv.conf"

// resolvMark starts the resolv.conf this program writes, so a restart knows it is its own.
const resolvMark = "# shebang-mesh: mesh names here, everything else to the resolver this replaced"

// pointDNS points the machine at the mesh's names. mode: auto (a container's
// resolv.conf, else systemd-resolved, else nothing), resolv or resolved. It
// returns how, where other queries go, and how to put things back.
func pointDNS(mode, iface, stateDir string, zones []string) (how string, upstream []string, undo func(), err error) {
	if mode == "auto" {
		switch {
		case inContainer():
			mode = "resolv"
		case resolvedRunning():
			mode = "resolved"
		default:
			return "", nil, nil, nil
		}
	}
	switch mode {
	case "resolv":
		return takeResolvConf(stateDir, zones)
	case "resolved":
		return useResolved(iface, zones)
	}
	return "", nil, nil, fmt.Errorf("SHEBANG_MESH_DNS=%s isn't one of auto, resolv, resolved or off", mode)
}

func inContainer() bool {
	for _, f := range []string{"/.dockerenv", "/run/.containerenv"} {
		if _, err := os.Stat(f); err == nil {
			return true
		}
	}
	return os.Getenv("container") != ""
}

func resolvedRunning() bool {
	if _, err := exec.LookPath("resolvectl"); err != nil {
		return false
	}
	_, err := os.Stat("/run/systemd/resolve/io.systemd.Resolve")
	return err == nil
}

// takeResolvConf: this program becomes the machine's resolver and passes on what
// isn't the mesh's. The file is written in place, since a container's is mounted.
func takeResolvConf(stateDir string, zones []string) (string, []string, func(), error) {
	cur, err := os.ReadFile(resolvConf)
	if err != nil {
		return "", nil, nil, err
	}
	saved := filepath.Join(stateDir, "resolv.conf.before")
	orig := string(cur)
	if strings.HasPrefix(orig, resolvMark) {
		// Left by a run that didn't get to put it back.
		b, err := os.ReadFile(saved)
		if err != nil {
			return "", nil, nil, errors.New("resolv.conf is this program's, but the one it replaced is lost")
		}
		orig = string(b)
	} else if err := os.WriteFile(saved, cur, 0o600); err != nil {
		return "", nil, nil, err
	}
	servers, search, options := parseResolv(orig)
	upstream := []string{}
	for _, s := range servers {
		if s != namesAddr {
			upstream = append(upstream, net.JoinHostPort(s, "53"))
		}
	}
	if len(upstream) == 0 {
		upstream = []string{"127.0.0.1:53"} // what resolv.conf means with no nameserver
	}
	var b strings.Builder
	b.WriteString(resolvMark + "\n")
	b.WriteString("nameserver " + namesAddr + "\n")
	if suffixes := searchDomains(servers, search, zones); len(suffixes) != 0 {
		b.WriteString("search " + strings.Join(suffixes, " ") + "\n")
	}
	for _, o := range options {
		b.WriteString("options " + o + "\n")
	}
	if err := os.WriteFile(resolvConf, []byte(b.String()), 0o644); err != nil {
		return "", nil, nil, err
	}
	undo := func() {
		_ = os.WriteFile(resolvConf, []byte(orig), 0o644)
		_ = os.Remove(saved)
	}
	return "resolv.conf", upstream, undo, nil
}

// Docker already sends bare names to its embedded resolver. resolve() then
// checks mesh peers after Compose siblings. Adding a search suffix here makes
// BusyBox skip bare names, and "search mesh.internal ." produces an invalid
// double dot in nslookup. Keep Docker's own list as-is.
func searchDomains(servers, search, zones []string) []string {
	for _, server := range servers {
		if server == "127.0.0.11" {
			return search
		}
	}
	if len(zones) == 0 {
		return search
	}
	out := []string{zones[0]}
	for _, suffix := range search {
		if suffix != "." && suffix != zones[0] {
			out = append(out, suffix)
		}
	}
	return out
}

// parseResolv: the nameservers, search domains and options lines of a resolv.conf.
func parseResolv(s string) (servers, search, options []string) {
	sc := bufio.NewScanner(strings.NewReader(s))
	for sc.Scan() {
		f := strings.Fields(sc.Text())
		if len(f) < 2 || strings.HasPrefix(f[0], "#") || strings.HasPrefix(f[0], ";") {
			continue
		}
		switch f[0] {
		case "nameserver":
			servers = append(servers, f[1])
		case "search", "domain":
			search = f[1:]
		case "options":
			options = append(options, strings.Join(f[1:], " "))
		}
	}
	return
}

// useResolved: systemd-resolved sends only the mesh's domains here, over the
// tunnel's interface; everything else resolves as before.
func useResolved(iface string, zones []string) (string, []string, func(), error) {
	if out, err := exec.Command("resolvectl", "dns", iface, namesAddr).CombinedOutput(); err != nil {
		return "", nil, nil, fmt.Errorf("resolvectl dns: %v: %s", err, strings.TrimSpace(string(out)))
	}
	args := []string{"domain", iface}
	for _, z := range zones {
		args = append(args, "~"+z)
	}
	if out, err := exec.Command("resolvectl", args...).CombinedOutput(); err != nil {
		_ = exec.Command("resolvectl", "revert", iface).Run()
		return "", nil, nil, fmt.Errorf("resolvectl domain: %v: %s", err, strings.TrimSpace(string(out)))
	}
	undo := func() { _ = exec.Command("resolvectl", "revert", iface).Run() }
	return "systemd-resolved", nil, undo, nil
}

// restoreResolv puts back a resolv.conf a run left behind (leave, after the tunnel is gone).
func restoreResolv(stateDir string) {
	cur, err := os.ReadFile(resolvConf)
	if err != nil || !strings.HasPrefix(string(cur), resolvMark) {
		return
	}
	if b, err := os.ReadFile(filepath.Join(stateDir, "resolv.conf.before")); err == nil {
		_ = os.WriteFile(resolvConf, b, 0o644)
	}
}
