# Agent machine access simulation

The Agents setup step and Settings → Connect an agent show two permissions for one agent key on one machine. Both start off. Scoped Tubs API access remains available for routine work. The Tubs API permission called Full access does not grant machine access.

| Permission | What the simulation represents |
| --- | --- |
| **Allow SSH access** | A normal shell as the dedicated non-admin user `tubs-agent`. It can run programs and work with the files that user can access. It has no sudo, privileged group membership, privileged sockets or privileged credentials. |
| **Allow Passwordless Sudo (Full Access)** | Requires SSH. The agent can run any command as root without a password. It can read secrets, change or delete anything, and create lasting access. |

Review the machine, agent, key fingerprint and expiry. The owner has two minutes to approve. Full Access always requires a separate risk acknowledgement and confirmation. If both permissions are requested together, cancelling before confirmation leaves both off. Cancelling an upgrade keeps existing SSH access.

The simulation expires 15 minutes after the first review begins. Changes never extend the deadline. Turning off Full Access leaves ordinary SSH. Turning off SSH retires the managed key and removes both permissions. Expiry also removes both permissions. Starting again after expiry needs a new review. No grant transfers to another machine or agent.

**Revocation has limits.** The simulation invalidates its own grants. On a real machine, an agent that had root could have copied secrets, changed the system or created other ways back in. Downgrade, revocation and expiry cannot undo those changes or guarantee that access has ended.

## Try it locally

From `tubd/`, run `node test/ui/mock.ts` and open the printed agent simulation URL on the same machine. Use a fresh browser context to try a new key after revocation. Stop the mock with Ctrl+C to discard the fixture.

The loopback stand-in models one owner and a disposable agent identity per browser context. Its temporary directory contains only a simulated account record and an audit log of approval, privilege changes, simulated use, expiry and revocation. The fixture checks expiry on each read, change and simulated use. There is no command execution, OS account creation, SSH key installation or sudo configuration. The ordinary dashboard disables both controls. Production tubd has no provisioning route.

Run `node --test test/agent-host.test.ts` for the permission model and `node test/ui/agent-host-flow.ts` for the dashboard flow. The tests use simulated identities and exercise no real SSH session, sudo command or owner authentication.
