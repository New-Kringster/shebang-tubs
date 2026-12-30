//go:build !windows

package main

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"time"
)

// lockDir holds a folder until the function it returns is called.
func lockDir(dir string) (func(), error) {
	d, err := os.Open(dir)
	if err != nil {
		return nil, err
	}
	for {
		if err = syscall.Flock(int(d.Fd()), syscall.LOCK_EX); !errors.Is(err, syscall.EINTR) {
			break
		}
	}
	if err != nil {
		d.Close()
		return nil, err
	}
	return func() { d.Close() }, nil
}

// place puts a copy of this program where the service runs it.
func place(from, to string) error {
	if from == to {
		return nil
	}
	b, err := os.ReadFile(from)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(to), 0o755); err != nil {
		return err
	}
	// Never through something that was left here.
	next := to + ".new"
	if err := os.Remove(next); err != nil && !os.IsNotExist(err) {
		return err
	}
	f, err := os.OpenFile(next, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o700)
	if err != nil {
		return err
	}
	_, err = f.Write(b)
	if err == nil {
		err = f.Chmod(0o755)
	}
	if err == nil {
		err = f.Sync()
	}
	if closed := f.Close(); err == nil {
		err = closed
	}
	if err == nil {
		err = os.Rename(next, to)
	}
	if err != nil {
		_ = os.Remove(next)
	}
	return err
}

// stopByHand stops a tunnel that runs without a service, "up" or
// "join --foreground", and says how to go back to it. Two would work on one
// interface.
func stopByHand(dir string) (func(), error) {
	none := func() {}
	s, ok := loadStatus(dir)
	// It writes every two seconds. An older one is over, and its number may be another program's.
	if !ok || s.PID <= 1 || s.PID == os.Getpid() || time.Since(time.Unix(s.UpdatedAt, 0)) > 15*time.Second {
		return none, nil
	}
	gone := func(err error) bool { return errors.Is(err, syscall.ESRCH) }
	if err := syscall.Kill(s.PID, syscall.SIGTERM); err != nil {
		if gone(err) {
			return none, nil
		}
		return nil, err
	}
	for i := 0; i < 50; i++ {
		if gone(syscall.Kill(s.PID, 0)) {
			return func() { startByHand(dir) }, nil
		}
		time.Sleep(100 * time.Millisecond)
	}
	return nil, errors.New("the tunnel that runs here didn't stop")
}

// startByHand starts the tunnel without a service or a terminal. It outlives
// this program.
func startByHand(dir string) {
	exe, err := os.Executable()
	if err != nil {
		return
	}
	cmd := exec.Command(exe, "up", "--state", dir)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if cmd.Start() == nil {
		fmt.Fprintln(os.Stderr, "The tunnel that ran here goes on in the background.")
	}
}
