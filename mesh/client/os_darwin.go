package main

import (
	"fmt"
	"os"
	"os/exec"
	"strings"
	"time"

	"golang.zx2c4.com/wireguard/tun"
)

const supportsJoin = true

// servicePath is what the service runs: a copy that only root can change.
// /usr/local/bin isn't such a place here. Homebrew on Intel gives it to a person.
const servicePath = "/Library/PrivilegedHelperTools/pro.shebang.mesh"

func requireRoot(what string) {
	if os.Geteuid() != 0 {
		fail("`shebang-mesh %s` makes a network interface, so it needs root: sudo shebang-mesh %s", what, what)
	}
}

func run(name string, args ...string) error {
	out, err := exec.Command(name, args...).CombinedOutput()
	if err != nil {
		return fmt.Errorf("%s %s: %s", name, strings.Join(args, " "), strings.TrimSpace(string(out)))
	}
	return nil
}

// macOS picks the utun number itself.
func createTun(mtu int) (tun.Device, string, error) {
	d, err := tun.CreateTUN("utun", mtu)
	if err != nil {
		return nil, "", err
	}
	name, err := d.Name()
	return d, name, err
}

func configureInterface(name, addr string, routes []string) error {
	// A machine moved to another network gets a new address: drop the old one, or
	// macOS keeps both and may send from the one the hub no longer accepts.
	if out, err := exec.Command("ifconfig", name).Output(); err == nil {
		for _, line := range strings.Split(string(out), "\n") {
			f := strings.Fields(line)
			if len(f) >= 2 && f[0] == "inet" && f[1] != addr {
				_ = run("ifconfig", name, "inet", f[1], "-alias")
			}
		}
	}
	if err := run("ifconfig", name, "inet", addr, addr, "netmask", "255.255.255.255", "up"); err != nil {
		return err
	}
	for _, r := range routes {
		if err := run("route", "-q", "-n", "add", "-inet", r, "-interface", name); err != nil {
			if err := run("route", "-q", "-n", "change", "-inet", r, "-interface", name); err != nil {
				return err
			}
		}
	}
	return nil
}

const plistPath = "/Library/LaunchDaemons/pro.shebang.mesh.plist"

func serviceAvailable() bool { return true }

func installService(exe, dir string) error {
	plist := fmt.Sprintf(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>pro.shebang.mesh</string>
  <key>ProgramArguments</key>
  <array><string>%s</string><string>up</string><string>--state</string><string>%s</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>StandardOutPath</key><string>/var/log/shebang-mesh.log</string>
  <key>StandardErrorPath</key><string>/var/log/shebang-mesh.log</string>
</dict>
</plist>
`, exe, dir)
	if err := os.WriteFile(plistPath, []byte(plist), 0o644); err != nil {
		return err
	}
	_ = run("launchctl", "bootout", "system/pro.shebang.mesh")
	return runService()
}

// runService starts the service that is installed, if there is one.
func runService() error {
	if _, err := os.Stat(plistPath); err != nil {
		return nil
	}
	// One that was running takes a moment to go, and until then a new one is refused.
	var err error
	for i := 0; i < 20; i++ {
		if err = run("launchctl", "bootstrap", "system", plistPath); err == nil {
			return nil
		}
		time.Sleep(250 * time.Millisecond)
	}
	return err
}

// stopService stops the tunnel and says how to go back to it.
func stopService() (func(), error) {
	loaded := func() bool { return run("launchctl", "print", "system/pro.shebang.mesh") == nil }
	if !loaded() {
		return func() {}, nil
	}
	_ = run("launchctl", "bootout", "system/pro.shebang.mesh")
	for i := 0; i < 40; i++ {
		if !loaded() {
			return func() { _ = runService() }, nil
		}
		time.Sleep(250 * time.Millisecond)
	}
	return nil, fmt.Errorf("the tunnel didn't stop")
}

func removeService() error {
	if _, err := os.Stat(plistPath); err != nil {
		return nil
	}
	if err := os.Remove(plistPath); err != nil {
		return err
	}
	// Last: from inside the service this stops the process running it.
	_ = run("launchctl", "bootout", "system/pro.shebang.mesh")
	return nil
}
