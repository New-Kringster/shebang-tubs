package main

import (
	"fmt"
	"os"
	"os/exec"
	"strings"

	"golang.zx2c4.com/wireguard/tun"
)

const supportsJoin = true

// servicePath is what the service runs: a copy that only root can change.
const servicePath = "/usr/local/bin/shebang-mesh"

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

func createTun(mtu int) (tun.Device, string, error) {
	d, err := tun.CreateTUN("shm0", mtu)
	if err != nil {
		return nil, "", err
	}
	name, err := d.Name()
	return d, name, err
}

func configureInterface(name, addr string, routes []string) error {
	if err := run("ip", "address", "flush", "dev", name); err != nil {
		return err
	}
	if err := run("ip", "address", "add", addr+"/32", "dev", name); err != nil {
		return err
	}
	if err := run("ip", "link", "set", name, "up"); err != nil {
		return err
	}
	for _, r := range routes {
		if err := run("ip", "route", "replace", r, "dev", name); err != nil {
			return err
		}
	}
	return nil
}

const unitPath = "/etc/systemd/system/shebang-mesh.service"

func serviceAvailable() bool {
	_, err := os.Stat("/run/systemd/system")
	return err == nil
}

func installService(exe, dir string) error {
	unit := fmt.Sprintf(`[Unit]
Description=shebang mesh: this machine on its owner's mesh hub
After=network-online.target
Wants=network-online.target

[Service]
ExecStart=%s up --state %q
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
`, exe, dir)
	if err := os.WriteFile(unitPath, []byte(unit), 0o644); err != nil {
		return err
	}
	if err := run("systemctl", "daemon-reload"); err != nil {
		return err
	}
	if err := run("systemctl", "enable", "shebang-mesh.service"); err != nil {
		return err
	}
	// Also when it runs already: with another head, or a newer program.
	return run("systemctl", "restart", "shebang-mesh.service")
}

// stopService stops the tunnel and says how to go back to it.
func stopService() (func(), error) {
	if _, err := os.Stat(unitPath); err != nil {
		return func() {}, nil
	}
	was, _ := exec.Command("systemctl", "show", "shebang-mesh.service", "-P", "ActiveState").Output()
	if err := run("systemctl", "stop", "shebang-mesh.service"); err != nil {
		return nil, err
	}
	return func() {
		if state := strings.TrimSpace(string(was)); state != "inactive" && state != "failed" {
			_ = runService()
		}
	}, nil
}

// runService starts the service that is installed, if there is one.
func runService() error {
	if _, err := os.Stat(unitPath); err != nil {
		return nil
	}
	return run("systemctl", "start", "shebang-mesh.service")
}

func removeService() error {
	if _, err := os.Stat(unitPath); err != nil {
		return nil
	}
	// From inside the service itself, disabling is enough: it exits right after.
	_ = run("systemctl", "disable", "shebang-mesh.service")
	if os.Getenv("INVOCATION_ID") == "" {
		_ = run("systemctl", "stop", "shebang-mesh.service")
	}
	if err := os.Remove(unitPath); err != nil {
		return err
	}
	return run("systemctl", "daemon-reload")
}
