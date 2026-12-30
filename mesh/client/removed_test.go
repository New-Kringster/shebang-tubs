package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestRevocationErasesCredentialsButSurvivesRestart(t *testing.T) {
	dir := t.TempDir()
	if err := saveState(dir, &State{Token: "was-enrolled", PrivateKey: "private", Config: &Config{}}); err != nil {
		t.Fatal(err)
	}
	saveStatus(dir, Status{LastHandshake: 123})
	if err := markRemoved(dir, "was-enrolled"); err != nil {
		t.Fatal(err)
	}
	st, err := loadState(dir)
	if err != nil || !st.Removed || st.Token != "" || st.PrivateKey != "" || st.Config != nil {
		t.Fatal("expected only the removal marker", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "status.json")); !os.IsNotExist(err) {
		t.Fatal("stale status after removal")
	}
	if err := saveState(dir, &State{Token: "explicit enrollment"}); err != nil {
		t.Fatal(err)
	}
	if st, err = loadState(dir); err != nil || st.Removed || st.Token != "explicit enrollment" {
		t.Fatal("explicit enrollment did not clear removal", err)
	}
}
