package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"golang.org/x/crypto/ssh"
	"golang.zx2c4.com/wireguard/conn"
	"golang.zx2c4.com/wireguard/device"
	"golang.zx2c4.com/wireguard/tun/netstack"
)

// cmdAssist connects this computer for one assist session. The tunnel lives
// inside this program (a userspace network stack), so it needs no admin
// rights and gives the computer no new network interface: the only thing
// reachable through it is this program's own SSH server, which runs commands
// as the person who started it and accepts only the helpers' keys.
func cmdAssist(server, code, removeDir string) {
	dir := checkRemoveDir(removeDir)
	cleanup := func() {
		if dir != "" {
			removeOwnDir(dir)
		}
	}

	priv, pub, err := newKeyPair()
	if err != nil {
		cleanup()
		fail("Couldn't make a key: %v", err)
	}
	_, hostPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		cleanup()
		fail("Couldn't make a key: %v", err)
	}
	signer, _ := ssh.NewSignerFromKey(hostPriv)
	hostKey := strings.TrimSpace(string(ssh.MarshalAuthorizedKey(signer.PublicKey())))

	fmt.Println("Connecting to shebang assist...")
	cfg, err := apiJoin(server, code, pub, hostKey)
	if err != nil {
		cleanup()
		var ae *apiError
		if errors.As(err, &ae) && (ae.Status == 404 || ae.Status == 410) {
			fail("This assist link has ended or was already used. Ask for a new one.")
		}
		fail("Couldn't connect: %v", err)
	}
	token := cfg.Token
	if cfg.Assist == nil {
		_ = apiLeave(server, token)
		cleanup()
		fail("That code isn't for an assist session.")
	}

	mtu := cfg.MTU
	if mtu == 0 {
		mtu = 1420
	}
	tdev, tnet, err := netstack.CreateNetTUN([]netip.Addr{netip.MustParseAddr(cfg.Node.Address)}, nil, mtu)
	if err != nil {
		quit(server, token, cleanup, 1, "Couldn't start the connection: %v", err)
	}
	dev := device.NewDevice(tdev, conn.NewDefaultBind(), device.NewLogger(device.LogLevelError, "shebang-assist: "))
	spec, err := specOf(cfg)
	if err == nil {
		err = configure(dev, priv, spec)
	}
	if err == nil {
		err = dev.Up()
	}
	if err != nil {
		quit(server, token, cleanup, 1, "Couldn't start the connection: %v", err)
	}
	ln, err := tnet.ListenTCP(&net.TCPAddr{Port: 22})
	if err != nil {
		quit(server, token, cleanup, 1, "Couldn't start the SSH server: %v", err)
	}
	report := func(typ, detail string) { go apiEvent(server, token, typ, detail) }
	srv := newSSHServer(signer, cfg.Assist, report)
	go srv.serve(ln)

	a := cfg.Assist
	fmt.Println()
	fmt.Printf("Connected. %s can now open a terminal on this computer, as you.\n", a.OwnerName)
	for _, f := range a.Forwards {
		fmt.Printf("They can also reach %s (port %d) on this computer.\n", f.Name, f.Port)
	}
	if t, err := time.Parse(time.RFC3339, a.ExpiresAt); err == nil {
		fmt.Printf("The session ends by itself at %s.\n", t.Local().Format("15:04"))
	}
	fmt.Println("Press Ctrl+C or close this window to disconnect. shebang assist then removes itself.")
	fmt.Println()

	done := make(chan string, 4)
	sig := make(chan os.Signal, 2)
	signal.Notify(sig, os.Interrupt, syscall.SIGTERM, syscall.SIGHUP)
	go func() {
		<-sig
		done <- "You stopped it here."
		// A second Ctrl+C while disconnecting: skip telling services, the hub ends the session on its own.
		<-sig
		cleanup()
		os.Exit(130)
	}()
	go func() {
		etag := cfg.Etag
		for {
			next, err := apiPoll(server, token, etag, 20)
			if errors.Is(err, errRemoved) {
				done <- "The session has ended (stopped from the page, ended by the helper, or out of time)."
				return
			}
			if err != nil {
				time.Sleep(2 * time.Second)
				continue
			}
			etag = next.Etag
			if next.Assist != nil {
				srv.setKeys(next.Assist.SSHKeys)
			}
		}
	}()
	if t, err := time.Parse(time.RFC3339, a.ExpiresAt); err == nil {
		go func() {
			time.Sleep(time.Until(t) + 5*time.Second)
			done <- "The session ran out of time."
		}()
	}

	reason := <-done
	fmt.Printf("\n%s Disconnecting...\n", reason)
	_ = ln.Close()
	srv.closeAll()
	dev.Close()
	quit(server, token, cleanup, 0, "Disconnected. shebang assist has been removed from this computer.")
}

// quit tells services this guest is gone (briefly: the hub ends it anyway), removes the program and exits.
func quit(server, token string, cleanup func(), code int, format string, a ...any) {
	short := &http.Client{Timeout: 3 * time.Second}
	saved := client
	client = short
	_ = apiLeave(server, token)
	client = saved
	cleanup()
	if code == 0 {
		fmt.Printf(format+"\n", a...)
	} else {
		fmt.Fprintf(os.Stderr, format+"\n", a...)
	}
	os.Exit(code)
}

// checkRemoveDir accepts only the temporary folder the assist scripts make: named
// shebang-assist..., holding nothing but this program.
func checkRemoveDir(dir string) string {
	if dir == "" {
		return ""
	}
	abs, err := filepath.Abs(dir)
	if err != nil || !strings.HasPrefix(filepath.Base(abs), "shebang-assist") {
		return ""
	}
	entries, err := os.ReadDir(abs)
	if err != nil || len(entries) > 3 {
		return ""
	}
	for _, e := range entries {
		if e.IsDir() || !strings.HasPrefix(e.Name(), "shebang-") {
			return ""
		}
	}
	return abs
}
