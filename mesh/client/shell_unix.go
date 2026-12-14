//go:build !windows

package main

import (
	"errors"
	"io"
	"os"
	"os/exec"

	"github.com/creack/pty"
	"golang.org/x/crypto/ssh"
)

const ptySupported = true

func userShell() string {
	if s := os.Getenv("SHELL"); s != "" {
		return s
	}
	return "/bin/sh"
}

// runCommand runs a helper's command (or a login shell) as this user, with a terminal when asked for one.
func runCommand(ch ssh.Channel, command string, p *ptyRequest, env []string, resize <-chan windowChange) int {
	sh := userShell()
	var c *exec.Cmd
	if command == "" {
		c = exec.Command(sh, "-l")
	} else {
		c = exec.Command(sh, "-c", command)
	}
	home, _ := os.UserHomeDir()
	c.Dir = home
	c.Env = append(cleanEnv(), env...)
	if p != nil {
		c.Env = append(c.Env, "TERM="+p.Term)
		f, err := pty.StartWithSize(c, &pty.Winsize{Rows: uint16(p.Rows), Cols: uint16(p.Columns)})
		if err != nil {
			_, _ = io.WriteString(ch.Stderr(), err.Error()+"\r\n")
			return 127
		}
		go func() {
			for w := range resize {
				_ = pty.Setsize(f, &pty.Winsize{Rows: uint16(w.Rows), Cols: uint16(w.Columns)})
			}
		}()
		go func() { _, _ = io.Copy(f, ch) }()
		_, _ = io.Copy(ch, f)
		return exitCode(c.Wait())
	}
	c.Stdin, c.Stdout, c.Stderr = ch, ch, ch.Stderr()
	return exitCode(c.Run())
}

func exitCode(err error) int {
	if err == nil {
		return 0
	}
	var ee *exec.ExitError
	if errors.As(err, &ee) {
		return ee.ExitCode()
	}
	return 127
}

// cleanEnv is this program's environment without anything of its own.
func cleanEnv() []string {
	var out []string
	for _, e := range os.Environ() {
		if len(e) > 13 && e[:13] == "SHEBANG_MESH_" {
			continue
		}
		out = append(out, e)
	}
	return out
}

func removeOwnDir(dir string) { _ = os.RemoveAll(dir) }
