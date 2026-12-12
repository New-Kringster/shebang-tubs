package main

import (
	"fmt"
	"io"
	"net"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
)

// sshServer is the assist guest's built-in SSH server. It only listens inside
// the tunnel, accepts only the session's keys, and runs everything as the
// person who started shebang assist.
type sshServer struct {
	cfg      *ssh.ServerConfig
	report   func(typ, detail string)
	mu       sync.Mutex
	keys     map[string]string
	forwards map[int]string
	conns    map[*ssh.ServerConn]struct{}
}

func newSSHServer(signer ssh.Signer, a *AssistInfo, report func(typ, detail string)) *sshServer {
	s := &sshServer{report: report, conns: map[*ssh.ServerConn]struct{}{}, forwards: map[int]string{}}
	for _, f := range a.Forwards {
		s.forwards[f.Port] = f.Name
	}
	s.setKeys(a.SSHKeys)
	s.cfg = &ssh.ServerConfig{
		PublicKeyCallback: func(_ ssh.ConnMetadata, k ssh.PublicKey) (*ssh.Permissions, error) {
			s.mu.Lock()
			who, ok := s.keys[string(k.Marshal())]
			s.mu.Unlock()
			if !ok {
				return nil, fmt.Errorf("key not allowed")
			}
			return &ssh.Permissions{Extensions: map[string]string{"who": who}}, nil
		},
		ServerVersion: "SSH-2.0-shebang-assist",
	}
	s.cfg.AddHostKey(signer)
	return s
}

// setKeys replaces the allowed keys; a key's comment (or its fingerprint) names who used it.
func (s *sshServer) setKeys(lines []string) {
	keys := map[string]string{}
	for _, l := range lines {
		k, comment, _, _, err := ssh.ParseAuthorizedKey([]byte(l))
		if err != nil {
			continue
		}
		if comment == "" {
			comment = ssh.FingerprintSHA256(k)
		}
		keys[string(k.Marshal())] = comment
	}
	s.mu.Lock()
	s.keys = keys
	s.mu.Unlock()
}

func (s *sshServer) serve(ln net.Listener) {
	for {
		c, err := ln.Accept()
		if err != nil {
			return
		}
		go s.handle(c)
	}
}

func (s *sshServer) closeAll() {
	s.mu.Lock()
	defer s.mu.Unlock()
	for c := range s.conns {
		_ = c.Close()
	}
}

func say(format string, a ...any) {
	fmt.Printf("%s  %s\n", time.Now().Format("15:04:05"), fmt.Sprintf(format, a...))
}

func (s *sshServer) handle(c net.Conn) {
	_ = c.SetDeadline(time.Now().Add(30 * time.Second))
	sc, chans, reqs, err := ssh.NewServerConn(c, s.cfg)
	if err != nil {
		_ = c.Close()
		return
	}
	_ = c.SetDeadline(time.Time{})
	who := sc.Permissions.Extensions["who"]
	s.mu.Lock()
	s.conns[sc] = struct{}{}
	s.mu.Unlock()
	say("%s connected.", who)
	s.report("ssh-open", who)
	defer func() {
		s.mu.Lock()
		delete(s.conns, sc)
		s.mu.Unlock()
		say("%s disconnected.", who)
		s.report("ssh-close", who)
	}()
	go ssh.DiscardRequests(reqs)
	// Closed when the helper's connection ends, so forwards waiting on a reply give up.
	gone := make(chan struct{})
	defer close(gone)
	for nc := range chans {
		switch nc.ChannelType() {
		case "session":
			ch, creqs, err := nc.Accept()
			if err == nil {
				go s.session(ch, creqs)
			}
		case "direct-tcpip":
			go s.direct(nc, gone)
		default:
			_ = nc.Reject(ssh.UnknownChannelType, "not supported")
		}
	}
}

type ptyRequest struct {
	Term          string
	Columns, Rows uint32
	Width, Height uint32
	Modes         string
}

type windowChange struct {
	Columns, Rows uint32
	Width, Height uint32
}

func (s *sshServer) session(ch ssh.Channel, reqs <-chan *ssh.Request) {
	defer ch.Close()
	var pty *ptyRequest
	env := []string{}
	resize := make(chan windowChange, 4)
	started := false
	for req := range reqs {
		switch req.Type {
		case "pty-req":
			var p ptyRequest
			if ssh.Unmarshal(req.Payload, &p) == nil {
				pty = &p
			}
			_ = req.Reply(pty != nil && ptySupported, nil)
		case "env":
			var e struct{ Name, Value string }
			if ssh.Unmarshal(req.Payload, &e) == nil && (e.Name == "LANG" || strings.HasPrefix(e.Name, "LC_")) {
				env = append(env, e.Name+"="+e.Value)
			}
			_ = req.Reply(true, nil)
		case "window-change":
			var w windowChange
			if ssh.Unmarshal(req.Payload, &w) == nil {
				select {
				case resize <- w:
				default:
				}
			}
		case "shell", "exec":
			if started {
				_ = req.Reply(false, nil)
				continue
			}
			started = true
			var cmd string
			if req.Type == "exec" {
				var e struct{ Command string }
				_ = ssh.Unmarshal(req.Payload, &e)
				cmd = e.Command
			}
			_ = req.Reply(true, nil)
			go func() {
				code := runCommand(ch, cmd, pty, env, resize)
				_, _ = ch.SendRequest("exit-status", false, ssh.Marshal(struct{ Status uint32 }{uint32(code)}))
				_ = ch.Close()
			}()
		case "subsystem":
			var e struct{ Name string }
			_ = ssh.Unmarshal(req.Payload, &e)
			if e.Name != "sftp" || started {
				_ = req.Reply(false, nil)
				continue
			}
			started = true
			_ = req.Reply(true, nil)
			go func() {
				home, _ := os.UserHomeDir()
				srv, err := sftp.NewServer(ch, sftp.WithServerWorkingDirectory(home))
				if err == nil {
					_ = srv.Serve()
				}
				_ = ch.Close()
			}()
		default:
			if req.WantReply {
				_ = req.Reply(false, nil)
			}
		}
	}
}

// direct forwards a helper's `ssh -L` to a port of this computer the session allows, on 127.0.0.1 only.
func (s *sshServer) direct(nc ssh.NewChannel, gone <-chan struct{}) {
	var d struct {
		Host       string
		Port       uint32
		OriginAddr string
		OriginPort uint32
	}
	if ssh.Unmarshal(nc.ExtraData(), &d) != nil {
		_ = nc.Reject(ssh.ConnectionFailed, "bad request")
		return
	}
	local := d.Host == "localhost" || d.Host == "127.0.0.1" || d.Host == "::1"
	if _, ok := s.forwards[int(d.Port)]; !ok || !local {
		_ = nc.Reject(ssh.Prohibited, "this session doesn't allow that port")
		return
	}
	c, err := net.DialTimeout("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(int(d.Port))), 5*time.Second)
	if err != nil {
		_ = nc.Reject(ssh.ConnectionFailed, err.Error())
		return
	}
	ch, reqs, err := nc.Accept()
	if err != nil {
		_ = c.Close()
		return
	}
	go ssh.DiscardRequests(reqs)
	// Each direction ends on its own: the helper finishing its request (EOF)
	// must not cut off the reply still coming back from the local service.
	back := make(chan struct{})
	go func() {
		_, _ = io.Copy(ch, c)
		_ = ch.CloseWrite()
		close(back)
	}()
	_, _ = io.Copy(c, ch)
	if tc, ok := c.(*net.TCPConn); ok {
		_ = tc.CloseWrite()
	} else {
		_ = c.Close()
	}
	select {
	case <-back:
	case <-gone:
	}
	_ = c.Close()
	_ = ch.Close()
}
