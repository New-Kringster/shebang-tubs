// shebang-mesh: puts a machine on its owner's mesh hub network.
//
//	shebang-mesh join <code> [--server URL] [--foreground] [--replace] [--control UID]
//	                                                            join for good (root): a tunnel kept up by a service
//	shebang-mesh up [--code CODE] [--server URL] [--state DIR]   run the tunnel in the foreground (services and containers)
//	shebang-mesh status                                         what this machine is on the hub
//	shebang-mesh control UID                                    let that user switch the tunnel off and on (root)
//	shebang-mesh leave                                          leave the hub and remove the service and this program
//	shebang-mesh assist <code> [--server URL] [--remove-dir DIR]   one assist session: no admin rights, nothing installed
//
// The machine makes its own WireGuard key; only the public half is sent. What
// the machine may reach is decided at the hub by its owner, not here.
package main

import (
	"flag"
	"fmt"
	"os"
	"strconv"
	"strings"
)

var version = "0.2.0"

const defaultServer = "https://services.shebang.pro"

func usage() {
	fmt.Fprint(os.Stderr, `shebang-mesh `+version+`: this machine on its owner's mesh hub network

  shebang-mesh join <code>       join for good: runs as a service (needs root)
  shebang-mesh up [--code CODE]  run the tunnel in the foreground (for containers and agents)
  shebang-mesh status            what this machine is on the hub
  shebang-mesh control UID       let that user switch the tunnel off and on
  shebang-mesh leave             leave the hub, remove the service and this program
  shebang-mesh assist <code>     one assist session: no admin rights, nothing installed

Options: --server URL (default `+defaultServer+`), --state DIR
         --replace    join: leave the head this machine is on once the new one accepts it
         --control ID join: the user who may switch the tunnel off and on
`)
}

// splitArgs takes a leading positional argument (the code) before the flags, so both
// "join CODE --server X" and "join --server X CODE" work.
func splitArgs(args []string) (string, []string) {
	if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		return args[0], args[1:]
	}
	return "", args
}

func fail(format string, a ...any) {
	fmt.Fprintf(os.Stderr, format+"\n", a...)
	os.Exit(1)
}

func main() {
	if len(os.Args) < 2 {
		usage()
		os.Exit(2)
	}
	cmd, rest := os.Args[1], os.Args[2:]
	code, rest := splitArgs(rest)
	fs := flag.NewFlagSet(cmd, flag.ExitOnError)
	server := fs.String("server", envOr("SHEBANG_MESH_SERVER", defaultServer), "shebang services address")
	stateDir := fs.String("state", envOr("SHEBANG_MESH_STATE", defaultStateDir()), "where this machine's key and token are kept")
	codeFlag := fs.String("code", os.Getenv("SHEBANG_MESH_CODE"), "join code")
	foreground := fs.Bool("foreground", false, "join without installing a service, and keep the tunnel up in the foreground")
	replace := fs.Bool("replace", false, "join: move here from the head this machine is on")
	controlFlag := fs.Int("control", 0, "join: the user id that may switch the tunnel off and on")
	removeDir := fs.String("remove-dir", "", "a temporary folder to delete on exit (assist)")
	_ = fs.Parse(rest)
	if code == "" && fs.NArg() > 0 {
		code = fs.Arg(0)
	}
	if code == "" {
		code = *codeFlag
	}
	srv := strings.TrimRight(*server, "/")

	switch cmd {
	case "join":
		if code == "" {
			fail("Give the join code: shebang-mesh join XXXX-XXXX-XXXX")
		}
		cmdJoin(srv, code, *stateDir, *foreground, *replace, *controlFlag)
	case "control":
		user, err := strconv.Atoi(code)
		if err != nil || user < 0 {
			fail("Give the id of the user: shebang-mesh control 1000")
		}
		cmdControl(*stateDir, user)
	case "up":
		cmdUp(srv, code, *stateDir)
	case "status":
		cmdStatus(*stateDir)
	case "leave":
		cmdLeave(*stateDir)
	case "assist":
		if code == "" {
			fail("Give the assist code from the page.")
		}
		cmdAssist(srv, code, *removeDir)
	case "version", "--version", "-v":
		fmt.Println(version)
	default:
		usage()
		os.Exit(2)
	}
}

func envOr(k, d string) string {
	if v := strings.TrimSpace(os.Getenv(k)); v != "" {
		return v
	}
	return d
}
