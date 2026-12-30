# mesh

The mesh hub: a WireGuard network where one head decides which machines
exist, which network each is on and what may reach what. Shebang services
runs it for shebang accounts; a tubs instance can run its own (tubd).

This folder is the only copy to change. shebang services brings it in with
its `scripts/sync-mesh.sh`, which records the commit in `mesh/SOURCE`.

- `src/hub.ts`: state and API logic. `src/hub-render.ts`: the hub's
  WireGuard peers and nftables ruleset, pure. `src/hub-routes.ts`: the
  routes for owners, machines and the agent.
- `src/host.ts`: what the hub needs from whatever runs it (`HubHost`), and
  `JsonHubHost`, its state in one JSON file.
- `src/hub-agent.ts` and `agent.Dockerfile`: the agent on the hub machine,
  the only thing that changes its network (NET_ADMIN, its own namespace).
- `src/hub-scripts.ts`, `src/assist-page.ts`: what people run and see.
- `client/`: `shebang-mesh`, the program machines run (Go).
  `SHEBANG_MESH_HUB_ENDPOINT` reaches the hub at another address than the
  one it gives (a head's own tubs, over Docker's network).

```sh
npm test          # the hub's logic and routes, on a stand-in host
npm run typecheck # uses tubd's TypeScript (run npm install in ../tubd)
```

The real kernel side (WireGuard, nftables, machines joining) is tested by
shebang services' `test/hub-lab.ts` and tubd's own-head lab.

## The switch at the computer

`shebang-mesh join CODE --server URL` installs a service that runs as root.
With `--control UID` that person can also reach `/var/run/shebang-mesh/control.sock`.
`GET /` says where the tunnel goes and `PUT / {"on": false}` turns it off
until it is turned on again, also after a restart. It never gives out the
token or the private key. Joining, moving to another head and leaving still
need root:

- `join --replace` moves a computer to another head. The first enrollment is
  given up only after the new head has accepted the code and sent something a
  tunnel can be made from. The old tunnel stops before anything is saved, so
  it can't clean up after the new one. The switch stays with the same person.
- `control UID` adds the switch to a computer that joined without one.

The service runs its own copy of the program, in a folder only root can
change: `/usr/local/bin/shebang-mesh` on Linux and
`/Library/PrivilegedHelperTools/pro.shebang.mesh` on macOS, where Homebrew can
own `/usr/local/bin`. Pass a code as `SHEBANG_MESH_CODE` when other people use
the computer, because they can read arguments.

Tubs Desktop's Tunnel page uses this (`desktop/src/tunnel.mjs`). After changing
the client, build it into `mesh/dist` and run `node test/mesh-switch-docker.ts`
in tubd: a computer with systemd and two heads, all in Docker. Set
`MESH_OLD_CLIENT` to a 0.1.0 build to move a computer that still runs it.

## IPv6 transport

WireGuard can reach the head and direct peers over IPv4 or IPv6. The
addresses inside the mesh stay IPv4, so DNS names, VLANs and existing
access rules keep working. Enter an IPv6 address such as `2001:db8::7`
in the Tubs head address field and set the UDP port separately. For a
combined endpoint such as `HUB_ENDPOINT`, use `[2001:db8::7]:51820`.

On a Docker host with working IPv6 routing, set `TUBD_MESH_IPV6=1` on
tubd before creating the head and enrolling tubs. This enables dual-stack
Docker networking for new head bridges and uses `tubd-mesh-dual` for the
shared sidecar bridge. Existing head networks retain their configuration.
Check that the host firewall permits the head's UDP port over IPv6.
The dashboard URL is configured separately and must also be reachable.

Use an IPv6 literal or an IPv6-only hostname to select IPv6 explicitly.
For direct access to tubs on the head machine across networks, use a
literal IPv6 address and enroll the local tubs with the updated head.
The head offers its IPv6 address with each local tub's WireGuard port.
A successful authenticated handshake selects the direct path. The hub
carries traffic when direct connectivity fails or enforcement is enabled.
An IPv6-only head requires IPv6 connectivity from each remote client.

## Instance gateways

A compatible head advertises version 1 on `GET /hub/v1/gateway`.
Tubs creates one Linux gateway for the instance, with a single WireGuard
interface and UDP socket. Each application still has an isolated network
namespace, its own DNS view and mesh /32. Its namespace holder runs
`shebang-mesh leaf` and connects over a private Docker /29. Only the
gateway negotiates tunnels. No host ports are published for these links.
Public tubs.dev ingress and raw TCP/UDP allocations are separate.

The gateway authenticates each /32 with the corresponding machine token on
`POST /hub/v1/gateway`. The head checks the tokens belong to one account,
groups their addresses under the gateway key, and supplies the same VLAN
and port allowances the head enforces. The gateway checks the source
address against the Docker interface before applying the rules to both
directions of each flow. Local shortcuts are subject to those rules too.
A head-only rule takes precedence for the entire gateway pair because
WireGuard chooses a peer by destination. Legacy machines and assist guests
reach gateway members through the head. An unreachable controller leaves
the last policy in effect for up to 85 seconds, then the gateway closes
forwarding. The head expires unconfirmed memberships after 90 seconds.

Authenticated echo probes measure each link. A failed direct route falls
back to the head while the endpoints find a common relay. A relay must
have healthy direct links to both gateways and permission for each of the
three pairs. The head ranks candidates by round-trip time and probe loss,
with a preference for an existing working relay. One intermediate gateway
forwards the original encrypted WireGuard datagrams inside its own links.
Transit uses internal link-local addresses and a 1320 byte mesh MTU.
Gateways periodically retry a direct path. Network Center reports the peer
relay name, measured latency and path changes.

Deploy the updated head before upgrading Tubs. Auto-detection leaves older
heads on individual tunnels. Set `TUBD_MESH_GATEWAY=0` to use the legacy
client or `TUBD_MESH_TRANSIT=0` to opt out of carrying other instances'
traffic. Restart tubd after changing either option. The shared gateway
requires Linux kernel WireGuard, nftables and Docker bridge networking.

Run `npm test` in mesh for policy and selection tests. For a real Docker
check, build the Linux client in mesh/dist under the name used by the
tubd Dockerfile and run `node test/gateway-docker.ts` in tubd.
