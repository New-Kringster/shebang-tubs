//go:build !windows

package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

func enrolled(server string) *State {
	c := &Config{}
	c.Node.ID, c.Node.Name, c.Node.Network, c.Node.Address = "n_1", "laptop", "default", "100.80.16.2"
	return &State{Server: server, Token: "shebang_node_secret", PrivateKey: "private-secret", Config: c}
}

func listenHere(t *testing.T, st *State) (*control, func(method, body string) (int, string)) {
	t.Helper()
	dir := t.TempDir()
	if err := saveState(dir, st); err != nil {
		t.Fatal(err)
	}
	sock := filepath.Join(dir, "run", "control.sock")
	c, err := startControl(st, dir, sock)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(c.close)
	client := &http.Client{Transport: &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "unix", sock)
	}}}
	return c, func(method, body string) (int, string) {
		t.Helper()
		req, _ := http.NewRequest(method, "http://mesh/", strings.NewReader(body))
		res, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		b, _ := io.ReadAll(res.Body)
		return res.StatusCode, string(b)
	}
}

func TestControlTellsWhereTheTunnelGoesButNoSecrets(t *testing.T) {
	st := enrolled("https://head.example")
	st.Control = os.Getuid()
	c, call := listenHere(t, st)
	saveStatus(c.dir, Status{PID: os.Getpid(), Interface: "shm0", LastHandshake: 1234, UpdatedAt: time.Now().Unix()})
	code, body := call("GET", "")
	if code != 200 {
		t.Fatal(code, body)
	}
	for _, secret := range []string{"shebang_node_secret", "private-secret"} {
		if strings.Contains(body, secret) {
			t.Fatal("a secret left the service: " + body)
		}
	}
	var v controlView
	if err := json.Unmarshal([]byte(body), &v); err != nil {
		t.Fatal(err)
	}
	if !v.On || v.Server != "https://head.example" || v.Node.ID != "n_1" || v.Node.Network != "default" || v.Node.Address != "100.80.16.2" || v.LastHandshake != 1234 {
		t.Fatalf("%+v", v)
	}
}

func TestControlIgnoresWhatAnEarlierRunWrote(t *testing.T) {
	st := enrolled("https://head.example")
	c, call := listenHere(t, st)
	saveStatus(c.dir, Status{PID: os.Getpid() + 1, LastHandshake: 1234, UpdatedAt: time.Now().Unix()})
	if _, body := call("GET", ""); strings.Contains(body, "1234") {
		t.Fatal("another run's handshake counted: " + body)
	}
}

func TestControlIsForOnePersonOnly(t *testing.T) {
	st := enrolled("https://head.example")
	st.Control = os.Getuid()
	c, _ := listenHere(t, st)
	info, err := os.Stat(c.path)
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatal(info.Mode(), err)
	}
	if info, err = os.Stat(filepath.Dir(c.path)); err != nil || info.Mode().Perm() != 0o755 {
		t.Fatal(info.Mode(), err)
	}
}

func TestSwitchingIsKeptAndSaidOnce(t *testing.T) {
	st := enrolled("https://head.example")
	c, call := listenHere(t, st)
	for i := 0; i < 2; i++ {
		if code, body := call("PUT", `{"on":false}`); code != 200 || !strings.Contains(body, `"on":false`) {
			t.Fatal(code, body)
		}
	}
	saved, err := loadState(c.dir)
	if err != nil || !saved.Off || saved.Token != "shebang_node_secret" {
		t.Fatal("off was not kept, or the enrollment was lost", err)
	}
	select {
	case <-c.switched:
	case <-time.After(time.Second):
		t.Fatal("nobody was told")
	}
	select {
	case <-c.switched:
		t.Fatal("told twice")
	case <-time.After(50 * time.Millisecond):
	}
	if code, body := call("PUT", `{"on":true}`); code != 200 || !strings.Contains(body, `"on":true`) {
		t.Fatal(code, body)
	}
	if saved, _ = loadState(c.dir); saved.Off {
		t.Fatal("on was not kept")
	}
}

func TestControlOnlySwitches(t *testing.T) {
	st := enrolled("https://head.example")
	c, call := listenHere(t, st)
	for _, body := range []string{"", "{}", `{"on":"yes"}`, `{"server":"https://elsewhere.example"}`} {
		if code, _ := call("PUT", body); code != 400 {
			t.Fatal(body, code)
		}
	}
	for _, method := range []string{"POST", "DELETE", "PATCH"} {
		if code, _ := call(method, `{"on":false}`); code != 405 {
			t.Fatal(method, code)
		}
	}
	if saved, _ := loadState(c.dir); saved.Off || saved.Server != "https://head.example" {
		t.Fatal("something changed")
	}
}

func TestASwitchedOffTunnelWaitsUntilItIsSwitchedOn(t *testing.T) {
	st := enrolled("https://head.example")
	st.Off = true
	c, call := listenHere(t, st)
	done := make(chan struct{})
	go func() { c.untilOn(); close(done) }()
	select {
	case <-done:
		t.Fatal("went on while off")
	case <-time.After(50 * time.Millisecond):
	}
	call("PUT", `{"on":true}`)
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("still waiting")
	}
}

func accepted(endpoint string) string {
	return `{"token":"new-token","node":{"id":"n_2","name":"laptop","network":"guests","address":"100.80.16.9"},"hub":{"publicKey":"` +
		strings.Repeat("A", 43) + `=","endpoint":"` + endpoint + `"}}`
}

// noService stands in for the tunnel this computer may really run.
func noService(t *testing.T, calls *[]string) {
	t.Helper()
	real := stopTunnel
	t.Cleanup(func() { stopTunnel = real })
	stopTunnel = func(string) (func(), error) {
		*calls = append(*calls, "stop")
		return func() { *calls = append(*calls, "resume") }, nil
	}
}

// Moving to another head: the new one has to accept this machine before the old one is told.
func TestJoiningAnotherHeadKeepsTheOldOneUntilItWorked(t *testing.T) {
	var calls []string
	head := func(name string, ok bool) *httptest.Server {
		s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			calls = append(calls, name+" "+r.Method+" "+r.URL.Path)
			if !ok {
				w.WriteHeader(400)
				_, _ = w.Write([]byte(`{"error":"used up"}`))
				return
			}
			_, _ = w.Write([]byte(accepted("127.0.0.1:51820")))
		}))
		t.Cleanup(s.Close)
		return s
	}
	noService(t, &calls)
	old, refuses, next := head("old", true), head("refuses", false), head("next", true)
	dir := t.TempDir()
	st := enrolled(old.URL)
	st.Control = 501
	st.Off = true
	if err := saveState(dir, st); err != nil {
		t.Fatal(err)
	}
	if _, err := enroll(refuses.URL, "CODE", dir); err == nil || !strings.Contains(err.Error(), "used up") {
		t.Fatal("expected the head's own words", err)
	}
	if kept, _ := loadState(dir); kept.Token != "shebang_node_secret" || len(calls) != 1 {
		t.Fatal("a refused join changed something", calls)
	}
	// Its key can't be saved: the new head hears so, and the old tunnel goes on.
	blocked := filepath.Join(dir, "state.json.tmp")
	if err := os.Mkdir(blocked, 0o700); err != nil {
		t.Fatal(err)
	}
	calls = nil
	if _, err := enroll(next.URL, "CODE", dir); err == nil {
		t.Fatal("joined without a key")
	}
	if got := strings.Join(calls, ","); got != "next POST /hub/v1/join,stop,next DELETE /hub/v1/node,resume" {
		t.Fatal(got)
	}
	_ = os.Remove(blocked)
	calls = nil
	now, err := enroll(next.URL, "CODE", dir)
	if err != nil {
		t.Fatal(err)
	}
	if now.Token != "new-token" || now.Control != 501 || now.Off || now.Config.Token != "" {
		t.Fatalf("%+v", now)
	}
	if want := "next POST /hub/v1/join,stop,old DELETE /hub/v1/node"; strings.Join(calls, ",") != want {
		t.Fatal(calls)
	}
}

// The tunnel to the old head still runs while this machine joins a new one. What it hears then is about the old one.
func TestTheOldTunnelLeavesTheNewHeadsStateAlone(t *testing.T) {
	st := enrolled("https://old.example")
	c, call := listenHere(t, st)
	moved := enrolled("https://new.example")
	moved.Token = "new-token"
	if err := saveState(c.dir, moved); err != nil {
		t.Fatal(err)
	}
	same := func(after string) {
		t.Helper()
		if saved, err := loadState(c.dir); err != nil || saved.Token != "new-token" || saved.Server != "https://new.example" || saved.Removed || saved.Off {
			t.Fatalf("%s: %+v %v", after, saved, err)
		}
	}
	c.keep(st, c.dir, st.Config)
	same("a change at the old head")
	if code, _ := call("PUT", `{"on":false}`); code != 500 {
		t.Fatal("switched a tunnel that is on its way out", code)
	}
	same("the switch")
	if err := markRemoved(c.dir, st.Token); !errors.Is(err, errMoved) {
		t.Fatal(err)
	}
	same("removed at the old head")
	if err := markRemoved(c.dir, "new-token"); err != nil {
		t.Fatal(err)
	}
	if saved, _ := loadState(c.dir); !saved.Removed || saved.Token != "" {
		t.Fatalf("%+v", saved)
	}
}

// Another head may accept this machine and still be no use to it. Then nothing is given up.
func TestAHeadThatCannotBeUsedLeavesTheOldOneAlone(t *testing.T) {
	for what, answer := range map[string]string{
		"no token":     strings.Replace(accepted("127.0.0.1:51820"), "new-token", "", 1),
		"no hub":       `{"token":"new-token","node":{"id":"n_2","address":"100.80.16.9"}}`,
		"no such hub":  accepted("nowhere.invalid:51820"),
		"no address":   strings.Replace(accepted("127.0.0.1:51820"), "100.80.16.9", "", 1),
		"a broken key": strings.Replace(accepted("127.0.0.1:51820"), "AAAA", "", 1),
		"a bad route":  strings.Replace(accepted("127.0.0.1:51820"), `"endpoint"`, `"allowedIps":["100.80.16.0/20","anywhere"],"endpoint"`, 1),
	} {
		var calls []string
		noService(t, &calls)
		head := func(name string) string {
			s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls = append(calls, name+" "+r.Method)
				_, _ = w.Write([]byte(answer))
			}))
			t.Cleanup(s.Close)
			return s.URL
		}
		dir, old, next := t.TempDir(), head("old"), head("next")
		if err := saveState(dir, enrolled(old)); err != nil {
			t.Fatal(err)
		}
		if _, err := enroll(next, "CODE", dir); err == nil {
			t.Fatal(what + ": joined")
		}
		if kept, err := loadState(dir); err != nil || kept.Token != "shebang_node_secret" || kept.Server != old {
			t.Fatal(what+": the first enrollment is gone", err)
		}
		want := "next POST,next DELETE"
		if what == "no token" {
			want = "next POST"
		}
		if got := strings.Join(calls, ","); got != want {
			t.Fatal(what, got)
		}
	}
}

// An old tunnel that saves at the very moment this machine moves mustn't win.
func TestSavesTakeTurns(t *testing.T) {
	old, moved := enrolled("https://old.example"), enrolled("https://new.example")
	moved.Token = "new-token"
	for i := 0; i < 150; i++ {
		dir := t.TempDir()
		if err := saveState(dir, old); err != nil {
			t.Fatal(err)
		}
		done := make(chan struct{})
		for w := 0; w < 3; w++ {
			go func() {
				for j := 0; j < 12; j++ {
					_ = saveRunning(dir, old.Token, old)
				}
				done <- struct{}{}
			}()
		}
		if err := saveState(dir, moved); err != nil {
			t.Fatal(err)
		}
		for w := 0; w < 3; w++ {
			<-done
		}
		if now, err := loadState(dir); err != nil || now.Token != "new-token" {
			t.Fatalf("round %d: %+v %v", i, now, err)
		}
	}
}

// Off, and its switch can't be opened: it waits. It must not crash and start over.
func TestOffWithoutASwitchWaits(t *testing.T) {
	if os.Getenv("MESH_TEST_OFF") == "1" {
		st := enrolled("https://head.example")
		st.Off = true
		switchOf(st, t.TempDir())
		return
	}
	cmd := exec.Command(os.Args[0], "-test.run=^TestOffWithoutASwitchWaits$", "-test.timeout=0")
	cmd.Env = append(os.Environ(), "MESH_TEST_OFF=1")
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	ended := make(chan error, 1)
	go func() { ended <- cmd.Wait() }()
	select {
	case err := <-ended:
		t.Fatal("it ended:", err)
	case <-time.After(time.Second):
		_ = cmd.Process.Kill()
		<-ended
	}
}

// What the service runs is a copy in a folder that only root can change.
func TestTheServiceGetsItsOwnCopy(t *testing.T) {
	dir := t.TempDir()
	from, to, victim := filepath.Join(dir, "download"), filepath.Join(dir, "root", "shebang-mesh"), filepath.Join(dir, "victim")
	for path, text := range map[string]string{from: "program", victim: "untouched"} {
		if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Mkdir(filepath.Dir(to), 0o755); err != nil {
		t.Fatal(err)
	}
	// Someone left a link where the copy is prepared.
	if err := os.Symlink(victim, to+".new"); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		if err := place(from, to); err != nil {
			t.Fatal(err)
		}
		from = to
	}
	b, _ := os.ReadFile(to)
	info, err := os.Lstat(to)
	if err != nil || string(b) != "program" || info.Mode() != 0o755 {
		t.Fatal(string(b), info, err)
	}
	if b, _ = os.ReadFile(victim); string(b) != "untouched" {
		t.Fatal("wrote through a link")
	}
}

// A strict umask, as some people give root, mustn't lock the person out of their own switch.
func TestTheSwitchCanBeReachedUnderAStrictUmask(t *testing.T) {
	old := syscall.Umask(0o077)
	defer syscall.Umask(old)
	dir := t.TempDir()
	sock := filepath.Join(dir, "run", "control.sock")
	for i := 0; i < 2; i++ {
		c, err := startControl(enrolled("https://head.example"), dir, sock)
		if err != nil {
			t.Fatal(err)
		}
		c.close()
		if info, err := os.Stat(filepath.Dir(sock)); err != nil || info.Mode().Perm() != 0o755 {
			t.Fatal(info.Mode(), err)
		}
		// Left by an earlier version.
		if err := os.Chmod(filepath.Dir(sock), 0o700); err != nil {
			t.Fatal(err)
		}
	}
}

type answer struct {
	*httptest.ResponseRecorder
	during func()
}

func (a answer) Write(b []byte) (int, error) { a.during(); return a.ResponseRecorder.Write(b) }
func (a answer) Flush()                      { a.during(); a.ResponseRecorder.Flush() }

// Switched off, the program starts over. Whoever asked hears the answer first.
func TestTheAnswerGoesOutBeforeTheTunnelStops(t *testing.T) {
	c, _ := listenHere(t, enrolled("https://head.example"))
	rec := answer{httptest.NewRecorder(), func() {
		if len(c.switched) != 0 {
			t.Error("told to stop before the answer was out")
		}
	}}
	c.ServeHTTP(rec, httptest.NewRequest("PUT", "http://mesh/", strings.NewReader(`{"on":false}`)))
	if !rec.Flushed || rec.Header().Get("content-length") != strconv.Itoa(rec.Body.Len()) {
		t.Fatal("the answer may still be on its way", rec.Header())
	}
	if len(c.switched) != 1 {
		t.Fatal("nobody was told")
	}
}

// A tunnel that somebody runs by hand has no service to stop. It goes too, or both would use one interface.
func TestATunnelRunByHandIsStopped(t *testing.T) {
	run := func(updated time.Time) (*exec.Cmd, chan error) {
		cmd := exec.Command("sleep", "30")
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		ended := make(chan error, 1)
		go func() { ended <- cmd.Wait() }()
		dir := t.TempDir()
		saveStatus(dir, Status{PID: cmd.Process.Pid, UpdatedAt: updated.Unix()})
		if _, err := stopByHand(dir); err != nil {
			t.Fatal(err)
		}
		return cmd, ended
	}
	_, ended := run(time.Now())
	select {
	case <-ended:
	case <-time.After(5 * time.Second):
		t.Fatal("it still runs")
	}
	// That one ended long ago. Something else may have its number now.
	other, ended := run(time.Now().Add(-time.Minute))
	select {
	case <-ended:
		t.Fatal("stopped something else")
	case <-time.After(100 * time.Millisecond):
		_ = other.Process.Kill()
		<-ended
	}
	if _, err := stopByHand(t.TempDir()); err != nil {
		t.Fatal(err)
	}
}
