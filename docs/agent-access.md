# Agents on your machines

**Fleet** shows the machines your agents run on. Press an agent to see and change which other machines it can open.

| | Starts | What it gives |
| --- | --- | --- |
| **SSH** | On | A shell as your own account: your files, your programs, your saved credentials. |
| **Sudo** | Off | Anything on the machine. |
| **Root SSH** | Off | The same as sudo. Shown when Tubs knows a machine by its root account. |

An agent on a new machine waits until you press **Allow**. Its machine stays closed until then.

## Add a machine

There is nothing to set up. When an agent signs in, or first uses Tubs after this arrived, its machine appears under **Fleet → Machines**. Press **Allow**. Tubs makes the keys, adds one line to `~/.ssh/authorized_keys`, recognises each machine by its host key, and keeps addresses up to date.

The machine needs an SSH server the others can reach. If it has none, its card has **Copy fix**: paste that into the chat of an agent there.

To keep a machine out, sign in with `--no-ssh` or run `shebang-tubs ssh off` there. It stays out until someone runs `shebang-tubs ssh setup`.

Works on Linux and macOS. Sudo off has not been tested on macOS yet.

## Turn it off

- **One agent, one machine:** under **Fleet → Machines**, press the agent and switch SSH off.
- **A machine:** its menu, then **Remove machine**. **Allow** on one of its agents brings it back. `shebang-tubs ssh off` on the machine removes the line too.
- **An agent:** **Revoke**.
- **All of it:** **Settings → Features → SSH for agents**. Everything you allowed is kept, and only you can turn it back on.

New connections stop within five minutes. Sessions that are already open stay open until they close.

## Know the limits

- **Sudo off is a guard rail, not a wall.** The agent has your account. It cannot use sudo in its session, but it can change files that run later as you, such as your shell settings or scheduled jobs. If the account is in the `docker` group, it can become root through Docker; its popup warns you.
- **Your Tubs machine holds the key.** Whoever has root there, or a copy of `.tubd/ssh/ca`, can open every machine in that list, with sudo.
- **Full access goes further.** An agent with full access to Tubs cannot use these switches, but it can change your sign-in, and so reach them. Keep agents on Scoped.
- **SSH keys you added yourself still work.** The switches only control what Tubs opened.
- **An agent's own machine is not covered.** It already runs there as you.
- **One agent per account.** Assistants that share an account on a machine share one sign-in, so they show as one agent.

## How it works

tubd is a small SSH certificate authority. The line in `authorized_keys` trusts it, for that machine's name only. When an agent opens a machine, tubd checks the switches and signs a certificate for that machine that lasts five minutes. With sudo off, the certificate runs the session with privilege gain blocked (`setpriv --no-new-privs`; `sandbox-exec` on macOS). The agent checks the machine's host key against the one recorded when it was added.

The code is in `tubd/src/modules/ssh/` and `cli/src/ssh.js`. From `tubd/`, `node test/ssh-docker.ts` tests it between real containers.
