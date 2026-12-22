package main

import (
	"encoding/json"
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

func saveState(dir string, s *State) error {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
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

func markRemoved(dir string) error {
	if err := saveState(dir, &State{Removed: true}); err != nil {
		return err
	}
	_ = os.Remove(filepath.Join(dir, "status.json"))
	return nil
}
