package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
)

// State is what a joined machine keeps: its key, its token and the last config it had.
type State struct {
	Removed    bool    `json:"removed,omitempty"`
	Server     string  `json:"server"`
	Token      string  `json:"token"`
	PrivateKey string  `json:"privateKey"`
	Config     *Config `json:"config"`
	// Off: switched off at this computer. It stays joined, and stays off after a restart.
	Off bool `json:"off,omitempty"`
	// Control: the user who may switch it without being root (control.go). 0 is nobody.
	Control int `json:"control,omitempty"`
}

func defaultStateDir() string {
	switch runtime.GOOS {
	case "darwin":
		return "/Library/Application Support/shebang-mesh"
	case "windows":
		return filepath.Join(envOr("ProgramData", `C:\ProgramData`), "shebang-mesh")
	}
	return "/var/lib/shebang-mesh"
}

func loadState(dir string) (*State, error) {
	b, err := os.ReadFile(filepath.Join(dir, "state.json"))
	if err != nil {
		return nil, err
	}
	var s State
	return &s, json.Unmarshal(b, &s)
}

// saveState and saveRunning take turns, also between programs: joining runs
// beside the tunnel it replaces.
func saveState(dir string, s *State) error {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	unlock, err := lockDir(dir)
	if err != nil {
		return err
	}
	defer unlock()
	return writeState(dir, s)
}

func writeState(dir string, s *State) error {
	b, _ := json.MarshalIndent(s, "", "  ")
	tmp := filepath.Join(dir, "state.json.tmp")
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, filepath.Join(dir, "state.json"))
}

// Status is what a running tunnel writes for `shebang-mesh status`.
type Status struct {
	PID           int            `json:"pid"`
	Interface     string         `json:"interface"`
	Mode          string         `json:"mode"`
	LastHandshake int64          `json:"lastHandshake"`
	ControlStale  bool           `json:"controlStale,omitempty"`
	Direct        []directStatus `json:"direct,omitempty"`
	UpdatedAt     int64          `json:"updatedAt"`
}

func saveStatus(dir string, s Status) {
	b, _ := json.Marshal(s)
	tmp := filepath.Join(dir, "status.json.tmp")
	if os.WriteFile(tmp, b, 0o600) == nil {
		_ = os.Rename(tmp, filepath.Join(dir, "status.json"))
	}
}

func loadStatus(dir string) (Status, bool) {
	var s Status
	b, err := os.ReadFile(filepath.Join(dir, "status.json"))
	if err != nil {
		return s, false
	}
	return s, json.Unmarshal(b, &s) == nil
}

// errMoved: this machine has joined another head since this tunnel started.
var errMoved = errors.New("this machine is on another mesh hub now")

// saveRunning saves what a running tunnel keeps, unless it is no longer the
// one this machine has: another join, or leaving, wins over an old tunnel.
func saveRunning(dir, token string, s *State) error {
	unlock, err := lockDir(dir)
	if err != nil {
		return err
	}
	defer unlock()
	now, err := loadState(dir)
	if err != nil {
		return err
	}
	if now.Token != token {
		return errMoved
	}
	return writeState(dir, s)
}

func markRemoved(dir, token string) error {
	if err := saveRunning(dir, token, &State{Removed: true}); err != nil {
		return err
	}
	_ = os.Remove(filepath.Join(dir, "status.json"))
	return nil
}
