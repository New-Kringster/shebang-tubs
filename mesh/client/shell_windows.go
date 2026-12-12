package main

import (
	"errors"
	"os"
	"os/exec"
	"strings"
	"syscall"

	"golang.org/x/crypto/ssh"
)

// No terminal emulation on Windows yet: commands and a plain PowerShell work,
// full-screen programs don't.
const ptySupported = false

func runCommand(ch ssh.Channel, command string, _ *ptyRequest, env []string, _ <-chan windowChange) int {
	var c *exec.Cmd
	if command == "" {
		c = exec.Command("powershell.exe", "-NoLogo", "-NoProfile")
	} else {
		c = exec.Command("cmd.exe", "/c", command)
	}
	home, _ := os.UserHomeDir()
	c.Dir = home
	c.Env = append(os.Environ(), env...)
	c.Stdin, c.Stdout, c.Stderr = ch, ch, ch.Stderr()
	err := c.Run()
	if err == nil {
		return 0
	}
	var ee *exec.ExitError
	if errors.As(err, &ee) {
		return ee.ExitCode()
	}
	return 127
}

// A running program can't delete itself on Windows: a hidden cmd waits for it to exit, then removes the folder.
func removeOwnDir(dir string) {
	if strings.ContainsAny(dir, `"&|<>^%`) {
		return
	}
	c := exec.Command("cmd.exe", "/c", `ping -n 3 127.0.0.1 >nul & rmdir /s /q "`+dir+`"`)
	c.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x00000008 | 0x00000200} // DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP
	_ = c.Start()
}
