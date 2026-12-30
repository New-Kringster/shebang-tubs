//go:build !windows

package main

// The tunnel's switch, for the person at this computer. The service runs as
// root, so it listens on a socket only that person can open and does two
// things there: say where the tunnel goes, and turn it off or on. Joining,
// moving to another head and leaving still need root.

import (
	"encoding/json"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"syscall"
	"time"
)

const controlPath = "/var/run/shebang-mesh/control.sock"

type controlView struct {
	Version       string `json:"version"`
	On            bool   `json:"on"`
	Server        string `json:"server"`
	LastHandshake int64  `json:"lastHandshake"`
	Stale         bool   `json:"stale"`
	Node          struct {
		ID       string `json:"id"`
		Name     string `json:"name"`
		Network  string `json:"network"`
		Address  string `json:"address"`
		Disabled bool   `json:"disabled"`
	} `json:"node"`
}

type control struct {
	st       *State
	dir      string
	path     string
	ln       net.Listener
	mu       sync.Mutex // st, and what is saved of it
	switched chan struct{}
}

// startControl listens at path for the user st names.
func startControl(st *State, dir, path string) (*control, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return nil, err
	}
	// The socket is for one person, but they have to get to it, whatever root's umask is.
	if err := os.Chmod(filepath.Dir(path), 0o755); err != nil {
		return nil, err
	}
	// A run that was killed leaves its socket behind.
	_ = os.Remove(path)
	// Nobody may open it in the moment before it has its owner.
	old := syscall.Umask(0o177)
	ln, err := net.Listen("unix", path)
	syscall.Umask(old)
	if err != nil {
		return nil, err
	}
	if st.Control != 0 {
		if err := os.Chown(path, st.Control, -1); err != nil {
			ln.Close()
			return nil, err
		}
	}
	c := &control{st: st, dir: dir, path: path, ln: ln, switched: make(chan struct{}, 1)}
	srv := &http.Server{Handler: c, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 5 * time.Second}
	go func() { _ = srv.Serve(ln) }()
	return c, nil
}

func (c *control) close() {
	if c != nil {
		c.ln.Close()
	}
}

func (c *control) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	changed := false
	switch r.Method {
	case http.MethodGet:
	case http.MethodPut:
		var want struct {
			On *bool `json:"on"`
		}
		if json.NewDecoder(io.LimitReader(r.Body, 1024)).Decode(&want) != nil || want.On == nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		var err error
		if changed, err = c.set(*want.On); err != nil {
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	b, _ := json.Marshal(c.view())
	w.Header().Set("content-type", "application/json")
	w.Header().Set("content-length", strconv.Itoa(len(b)))
	_, _ = w.Write(b)
	if changed {
		// Switching off starts this program over, so the answer goes out first.
		_ = http.NewResponseController(w).Flush()
		select {
		case c.switched <- struct{}{}:
		default:
		}
	}
}

func (c *control) view() controlView {
	c.mu.Lock()
	defer c.mu.Unlock()
	v := controlView{Version: version, On: !c.st.Off, Server: c.st.Server}
	if n := c.st.Config; n != nil {
		v.Node.ID, v.Node.Name, v.Node.Network, v.Node.Address, v.Node.Disabled = n.Node.ID, n.Node.Name, n.Node.Network, n.Node.Address, n.Node.Disabled
	}
	if s, ok := loadStatus(c.dir); ok && s.PID == os.Getpid() && time.Since(time.Unix(s.UpdatedAt, 0)) < 15*time.Second {
		v.LastHandshake, v.Stale = s.LastHandshake, s.ControlStale
	}
	return v
}

// set saves the switch and says whether that changed anything.
func (c *control) set(on bool) (bool, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.st.Off == !on {
		return false, nil
	}
	c.st.Off = !on
	if err := saveRunning(c.dir, c.st.Token, c.st); err != nil {
		c.st.Off = on
		return false, err
	}
	return true, nil
}

func (c *control) off() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.st.Off
}

// untilOn waits while the tunnel is switched off.
func (c *control) untilOn() {
	for c.off() {
		<-c.switched
	}
}

// keep saves the head's latest word without losing the switch.
func (c *control) keep(st *State, dir string, cfg *Config) {
	if c != nil {
		c.mu.Lock()
		defer c.mu.Unlock()
	}
	st.Config = cfg
	_ = saveRunning(dir, st.Token, st)
}

// again starts this program over with nothing left of the tunnel it had. The
// service manager sees the same process, so it isn't taken for a crash. It may
// have been a "join", which mustn't be done twice.
func again(dir string) {
	if exe, err := os.Executable(); err == nil {
		_ = syscall.Exec(exe, []string{os.Args[0], "up", "--state", dir}, os.Environ())
	}
	os.Exit(1)
}
