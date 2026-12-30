package main

import (
	"errors"
	"fmt"
	"net"
	"os"
	"os/signal"
	"path/filepath"
	"sync/atomic"
	"syscall"
	"time"
)

func cmdJoin(server, code, dir string, foreground, replace bool, user int) {
	if !supportsJoin {
		fail("Joining %s machines for good isn't available yet. Assist sessions work here.", osName())
	}
	requireRoot("join")
	if s, err := loadState(dir); err == nil && s.Token != "" && !replace {
		fail("This machine is already on the mesh hub as %s. Run `shebang-mesh leave` first to join again.", s.Config.Node.Name)
	}
	st := joinWith(server, code, dir)
	cfg := st.Config
	if user != 0 {
		st.Control = user
		if err := saveState(dir, st); err != nil {
			fail("Joined, but couldn't save who may switch the tunnel: %v", err)
		}
	}
	fmt.Printf("Joined as %s, address %s, on network %s.\n", cfg.Node.Name, cfg.Node.Address, cfg.Node.Network)
	if foreground || !serviceAvailable() {
		if !foreground {
			fmt.Println("No service manager found, so the tunnel runs here in the foreground. Stop it with Ctrl+C.")
		}
		runTunnel(st, dir)
		return
	}
	if err := startService(dir); err != nil {
		// After a move, the program that was there can carry the new tunnel.
		_ = runService()
		fail("Joined, but the service couldn't be installed: %v\nRun `shebang-mesh up` to bring the tunnel up by hand.", err)
	}
	fmt.Println("The tunnel runs as a service and starts with the machine.")
	fmt.Println("  Check it:   shebang-mesh status")
	fmt.Println("  Remove it:  sudo shebang-mesh leave")
}

// cmdControl lets one user switch the tunnel without being root, and restarts
// it with this program, which may be newer than the one that joined.
func cmdControl(dir string, user int) {
	requireRoot("control")
	if st, err := loadState(dir); err != nil || st.Token == "" {
		fail("This machine isn't on a mesh hub.")
	}
	if !serviceAvailable() {
		fail("There's no service manager here to start the tunnel again, so nothing was changed.")
	}
	// The running tunnel saves too, and would put back who could switch it before.
	resume, err := stopTunnel(dir)
	if err != nil {
		fail("Couldn't stop the tunnel: %v", err)
	}
	st, err := loadState(dir)
	if err == nil && st.Token == "" {
		err = errors.New("it was just removed from its hub")
	}
	if err == nil {
		st.Control, st.Off = user, false
		err = saveState(dir, st)
	}
	if err != nil {
		resume()
		fail("Couldn't save who may switch the tunnel: %v", err)
	}
	if err := startService(dir); err != nil {
		resume()
		fail("Couldn't restart the tunnel: %v", err)
	}
}

// startService has the service run its own copy of this program.
func startService(dir string) error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	if exe, err = filepath.EvalSymlinks(exe); err != nil {
		return err
	}
	if err := place(exe, servicePath); err != nil {
		return err
	}
	return installService(servicePath, dir)
}

func joinWith(server, code, dir string) *State {
	st, err := enroll(server, code, dir)
	if err != nil {
		fail("%v", err)
	}
	return st
}

// enroll registers this machine with a code and keeps its key and token. On
// another head already, it leaves that one once the new one has accepted it.
func enroll(server, code, dir string) (*State, error) {
	priv, pub, err := newKeyPair()
	if err != nil {
		return nil, fmt.Errorf("Couldn't make a key: %w", err)
	}
	cfg, err := apiJoin(server, code, pub, "")
	if err != nil {
		return nil, fmt.Errorf("Couldn't join: %w", err)
	}
	st := &State{Server: server, Token: cfg.Token, PrivateKey: priv, Config: cfg}
	cfg.Token = ""
	if st.Token == "" {
		return nil, fmt.Errorf("Couldn't join: %s sent no key for this machine", server)
	}
	old, err := loadState(dir)
	joined := err == nil && old.Token != ""
	resume := func() {}
	if joined {
		st.Control = old.Control
		// Nothing is given up for a head that this machine can't use. And the
		// tunnel to the old one stops first: one from before 0.2.0 would take
		// the new key and service down with it once it hears that it left.
		if err = usable(cfg); err == nil {
			resume, err = stopTunnel(dir)
		}
		if err != nil {
			_ = apiLeave(server, st.Token)
			return nil, fmt.Errorf("Couldn't move to %s: %w", server, err)
		}
	}
	if err := saveState(dir, st); err != nil {
		_ = apiLeave(server, st.Token)
		resume()
		return nil, fmt.Errorf("Couldn't save this machine's key in %s: %w", dir, err)
	}
	if joined {
		if err := apiLeave(old.Server, old.Token); err != nil {
			fmt.Fprintf(os.Stderr, "%s didn't confirm that this machine left (%v)\n", old.Server, err)
		}
	}
	return st, nil
}

// stopTunnel stops the tunnel this machine has, before what it saved changes,
// and says how to go back to it. The tests have one of their own.
var stopTunnel = func(dir string) (func(), error) {
	service, err := stopService()
	if err != nil {
		return nil, err
	}
	byHand, err := stopByHand(dir)
	if err != nil {
		service()
		return nil, err
	}
	return func() { service(); byHand() }, nil
}

// usable: whether a tunnel can be made from what a head sent.
func usable(cfg *Config) error {
	if net.ParseIP(cfg.Node.Address) == nil {
		return errors.New("it gave this machine no address")
	}
	if _, err := keyHex(cfg.Hub.PublicKey); err != nil {
		return fmt.Errorf("it sent no valid key: %w", err)
	}
	if hubEndpoint(cfg) == "" {
		return errors.New("it didn't say where its hub is")
	}
	for _, route := range cfg.Hub.AllowedIPs {
		if _, _, err := net.ParseCIDR(route); err != nil {
			return err
		}
	}
	_, err := hubPeer(cfg)
	return err
}

func cmdUp(server, code, dir string) {
	if !supportsJoin {
		fail("Running a tunnel on %s isn't available yet. Assist sessions work here.", osName())
	}
	requireRoot("up")
	st, err := loadState(dir)
	if err == nil && st.Removed {
		fail("This machine was removed. Run shebang-mesh join with a new code to enroll it again.")
	}
	if err != nil && !os.IsNotExist(err) {
		fail("Could not read mesh state: %v", err)
	}
	if err == nil && (st.Token == "" || st.Config == nil || st.PrivateKey == "") {
		fail("Incomplete mesh state. Join explicitly to enroll again.")
	}
	if err != nil {
		if code == "" {
			fail("This machine hasn't joined yet. Run `shebang-mesh up --code XXXX-XXXX-XXXX` or `shebang-mesh join <code>`.")
		}
		st = joinWith(server, code, dir)
		fmt.Printf("Joined as %s, address %s, on network %s.\n", st.Config.Node.Name, st.Config.Node.Address, st.Config.Node.Network)
	}
	runTunnel(st, dir)
}

// switchOf opens the switch, and waits there while the tunnel is off.
func switchOf(st *State, dir string) *control {
	var c *control
	if st.Control != 0 {
		var err error
		if c, err = startControl(st, dir, controlPath); err != nil {
			fmt.Fprintf(os.Stderr, "couldn't open the tunnel's switch: %v\n", err)
			c = nil
		}
	}
	if !st.Off {
		return c
	}
	fmt.Println("The tunnel is switched off at this computer.")
	if c == nil {
		// Never go on by itself. "shebang-mesh control" turns it on.
		for {
			time.Sleep(time.Hour)
		}
	}
	c.untilOn()
	fmt.Println("The tunnel was switched on.")
	return c
}

// runTunnel brings the tunnel up and keeps it in step with services until stopped or removed.
func runTunnel(st *State, dir string) {
	ctl := switchOf(st, dir)
	// What this program can do here: direct paths need the filter that checks what comes in over them.
	caps := []string{}
	if directWanted() && filterReady() {
		caps = []string{"direct", "direct-ipv6"}
	}
	cfg := st.Config
	var controlStale atomic.Bool
	if fresh, err := apiPoll(st.Server, st.Token, "", 0, caps...); err == nil {
		cfg = fresh
		// It may have been moved while it was off. The switch tells where it is now.
		ctl.keep(st, dir, fresh)
	} else if errors.Is(err, errRemoved) {
		removed(dir, st.Token)
	} else {
		// A cached config can reach the hub, but its direct grants may have
		// been revoked while the client was stopped.
		controlStale.Store(true)
		fmt.Fprintf(os.Stderr, "services didn't answer (%v); starting through the hub only\n", err)
	}
	mtu := cfg.MTU
	if mtu == 0 {
		mtu = 1420
	}
	dev, err := openTunnel(mtu)
	if err != nil {
		fail("Couldn't make the network interface: %v", err)
	}
	name := dev.Name()
	// The tunnel goes before the filter, so no direct peer is ever left unfiltered.
	down := func() {
		nameService.close()
		dev.Close()
		removeFilter()
	}
	hub, err := hubPeer(cfg)
	if err != nil {
		dev.Close()
		fail("%v", err)
	}
	ps := newPeers(dev, st.PrivateKey)
	if err := ps.sync([]peerConf{hub}); err != nil {
		dev.Close()
		fail("Couldn't set up the tunnel: %v", err)
	}
	if err := configureInterface(name, cfg.Node.Address, cfg.Hub.AllowedIPs); err != nil {
		dev.Close()
		fail("Couldn't set up %s: %v", name, err)
	}
	m := newMesh(ps, hub, caps)
	// The filter goes in before any direct peer can send: without it, direct paths stay off.
	ownFilter := func(c *Config) {
		if !m.canDirect() {
			return
		}
		if err := applyFilter(name, c.Filter); err != nil {
			fmt.Fprintf(os.Stderr, "couldn't put this machine's filter in place (%v); everything goes through the hub\n", err)
			m.setCaps([]string{})
			_ = m.tick()
			removeFilter()
		}
	}
	// A filter left by an earlier run that went direct would only get in the way now.
	if !m.canDirect() {
		removeFilter()
	}
	ownFilter(cfg)
	m.update(cfg, hub)
	if controlStale.Load() {
		m.dropPaths()
	}
	_ = m.tick()
	via := "through the hub only"
	if m.canDirect() && !controlStale.Load() {
		via = "direct to other machines where it can, otherwise through the hub"
	}
	fmt.Printf("Tunnel up on %s (%s WireGuard) as %s (%s), %s at %s.\n", name, dev.Mode(), cfg.Node.Name, cfg.Node.Address, via, cfg.Hub.Endpoint)
	if r := startNames(cfg.DNS, name, dir); r != nil {
		fmt.Printf("Other machines answer by name here: <machine>.%s (through %s).\n", cfg.DNS.Domain, r.how)
	}

	sig := make(chan os.Signal, 1)
	signal.Notify(sig, os.Interrupt, syscall.SIGTERM)
	go func() {
		<-sig
		fmt.Println("Stopping the tunnel.")
		down()
		ctl.close()
		os.Exit(0)
	}()
	if ctl != nil {
		go func() {
			for !ctl.off() {
				<-ctl.switched
			}
			fmt.Println("Switched off at this computer.")
			down()
			again(dir)
		}()
	}
	go func() {
		for {
			time.Sleep(time.Second)
			if err := m.tick(); err != nil {
				fmt.Fprintf(os.Stderr, "couldn't update the tunnel's peers: %v\n", err)
			}
		}
	}()
	go func() {
		for {
			stats, _ := dev.stats()
			saveStatus(dir, Status{PID: os.Getpid(), Interface: name, Mode: dev.Mode(), LastHandshake: stats[m.hubKey()].LastHandshake, Direct: m.status(), ControlStale: controlStale.Load(), UpdatedAt: time.Now().Unix()})
			time.Sleep(2 * time.Second)
		}
	}()
	go func() {
		for {
			time.Sleep(5 * time.Second)
			r := m.report()
			r.Denied = filterDenied(m.address())
			if err := apiReport(st.Server, st.Token, r); errors.Is(err, errRemoved) {
				return
			}
		}
	}()

	etag, backoff := cfg.Etag, time.Second
	addr, routes := cfg.Node.Address, fmt.Sprint(cfg.Hub.AllowedIPs)
	m.setAddress(addr)
	lastResolve := time.Now()
	// Direct peers last only as long as services keeps confirming them: a rule taken away while
	// this machine can't hear about it mustn't stay open on a direct path.
	lastOK := time.Now()
	for {
		next, err := apiPoll(st.Server, st.Token, etag, 25, m.capList()...)
		if errors.Is(err, errRemoved) {
			dev.Close()
			removeFilter()
			removed(dir, st.Token)
		}
		if err != nil {
			var denied *apiError
			unauthorized := errors.As(err, &denied) && (denied.Status == 401 || denied.Status == 403)
			if !controlStale.Load() && (unauthorized || time.Since(lastOK) > unconfirmedFor) {
				controlStale.Store(true)
				m.dropPaths()
				_ = m.tick()
				fmt.Fprintf(os.Stderr, "can't reach %s to confirm the rules; everything goes through the hub until it can\n", st.Server)
			}
			time.Sleep(backoff)
			backoff = min(backoff*2, time.Minute)
			continue
		}
		backoff, lastOK = time.Second, time.Now()
		// The hub's address may move: look it up again every ten minutes even without a change.
		if next.Etag == etag && time.Since(lastResolve) < 10*time.Minute && !controlStale.Load() {
			continue
		}
		controlStale.Store(false)
		etag, lastResolve = next.Etag, time.Now()
		if h, err := hubPeer(next); err == nil {
			hub = h
		} else {
			fmt.Fprintf(os.Stderr, "%v\n", err)
		}
		if next.Node.Address != addr || fmt.Sprint(next.Hub.AllowedIPs) != routes {
			if err := configureInterface(name, next.Node.Address, next.Hub.AllowedIPs); err == nil {
				addr, routes = next.Node.Address, fmt.Sprint(next.Hub.AllowedIPs)
				m.setAddress(addr)
			}
		}
		ownFilter(next)
		nameService.set(next.DNS)
		m.update(next, hub)
		if err := m.tick(); err != nil {
			fmt.Fprintf(os.Stderr, "couldn't apply the new config: %v\n", err)
		}
		if next.Node.Network != cfg.Node.Network && next.Node.Network != "" {
			fmt.Printf("The owner moved this machine to network %s; its address is now %s.\n", next.Node.Network, next.Node.Address)
		}
		if next.Node.Disabled != cfg.Node.Disabled {
			if next.Node.Disabled {
				fmt.Println("The owner switched this machine off at the hub; it stays joined.")
			} else {
				fmt.Println("The owner switched this machine back on.")
			}
		}
		cfg = next
		ctl.keep(st, dir, next)
	}
}

// removed: the owner took this machine off the hub. Its key and service go; nothing restarts it.
func removed(dir, token string) {
	// Replace credentials atomically before stopping the service. A supervisor
	// can restart "up" with the original multi-use code still in its environment.
	err := markRemoved(dir, token)
	if errors.Is(err, errMoved) {
		// It left for another head. The key and the service are that one's now.
		os.Exit(0)
	}
	fmt.Println("This machine was removed from the mesh hub by its owner. Removing its key and service.")
	if err != nil {
		fmt.Fprintf(os.Stderr, "Could not clear removed credentials: %v\n", err)
	}
	nameService.close()
	dropControl()
	_ = removeService()
	os.Exit(0)
}

func cmdStatus(dir string) {
	st, err := loadState(dir)
	if err != nil || st.Config == nil {
		fmt.Println("Not on a mesh hub.")
		return
	}
	c := st.Config
	fmt.Printf("Machine:  %s\nAddress:  %s\nNetwork:  %s\nHub:      %s\nServer:   %s\n", c.Node.Name, c.Node.Address, c.Node.Network, c.Hub.Endpoint, st.Server)
	s, ok := loadStatus(dir)
	switch {
	case st.Off:
		fmt.Println("Tunnel:   switched off at this computer")
	case !ok || time.Since(time.Unix(s.UpdatedAt, 0)) > 15*time.Second:
		fmt.Println("Tunnel:   not running")
	case s.LastHandshake == 0:
		fmt.Printf("Tunnel:   running on %s (%s WireGuard), no handshake with the hub yet\n", s.Interface, s.Mode)
	default:
		fmt.Printf("Tunnel:   running on %s (%s WireGuard), last handshake %s ago\n", s.Interface, s.Mode, time.Since(time.Unix(s.LastHandshake, 0)).Round(time.Second))
	}
	if c.Node.Disabled {
		fmt.Println("          switched off at the hub by the owner")
	}
	if ok && time.Since(time.Unix(s.UpdatedAt, 0)) <= 15*time.Second {
		if s.ControlStale {
			fmt.Println("The head has stopped confirming rules and DNS. Check the control connection.")
		}
		for i, d := range s.Direct {
			label := "          "
			if i == 0 {
				label = "Direct:   "
			}
			switch d.State {
			case "direct":
				fmt.Printf("%s%s, direct at %s\n", label, d.Name, d.Endpoint)
			case "trying":
				fmt.Printf("%s%s, trying %s (through the hub meanwhile)\n", label, d.Name, d.Endpoint)
			default:
				fmt.Printf("%s%s, through the hub (no direct path yet)\n", label, d.Name)
			}
		}
	}
}

// dropControl removes the switch's socket: there is no tunnel left to switch.
func dropControl() {
	if controlPath != "" {
		_ = os.RemoveAll(filepath.Dir(controlPath))
	}
}

func cmdLeave(dir string) {
	requireRoot("leave")
	st, err := loadState(dir)
	// First, so the tunnel can't write or clean up beside this.
	if err := removeService(); err != nil {
		fmt.Fprintf(os.Stderr, "couldn't remove the service: %v\n", err)
	}
	if err == nil && st.Token != "" {
		if err := apiLeave(st.Server, st.Token); err != nil {
			fmt.Fprintf(os.Stderr, "services didn't confirm (%v); removing this machine's side anyway\n", err)
		}
	}
	dropInterface()
	removeFilter()
	restoreResolv(dir)
	_ = os.RemoveAll(dir)
	dropControl()
	// The service's copy, and the one people type.
	for _, path := range []string{servicePath, "/usr/local/bin/shebang-mesh"} {
		if path != "" {
			_ = os.Remove(path)
		}
	}
	fmt.Println("Left the mesh hub. The service, the key and shebang-mesh are removed.")
}
