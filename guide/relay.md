# Host a private Tubs relay

One public Linux Docker host runs a Tubs head. Other Linux Tubs instances
connect out to it. The same image handles both roles. Each deployment can
choose the owner's MQTT and TURN services. The mesh, port forwards and
application credentials are independent of controller or worker privileges.
No Shebang account, beta access, internal dashboard or tubs.dev address is
needed. Nothing is published by a fresh install.

## Plan with the owner

Identify the public IPv4 server, a DNS name with a direct A record pointing
there, the nodes, and the services to expose. Check existing ports and
network policy. Get the owner's agreement to each public mapping, mesh
migration and service interruption. Avoid proxying this DNS name through
a CDN. Only publish an AAAA record if all advertised protocols support it
on this host. This setup uses IPv4 for TURN.

Use the same current Tubs build on all machines. Keep the dashboard on
loopback, complete owner setup privately and use the authenticated CLI for
settings. Use SSH with Docker privileges for the relay commands. Run this
function from the correct Compose directory on each host, including any
project and env flags the installation normally uses.

```sh
relay() { docker compose exec -T tubd node src/relay/setup.ts "$@"; }
```

Check the provider firewall as well as Docker's published ports. Restrict
source networks where possible. Opening a port through Docker can bypass
host firewall rules. The head uses the following ports.

| Port | Purpose |
|---|---|
| TCP 443 and UDP 51820 | HTTPS mesh API and WireGuard |
| TCP 8443 and 8883 | Provisioning, app API and MQTT over WebSockets on 8443, native MQTT over TLS on 8883 |
| TCP and UDP 3478, UDP 49160–49259 | STUN, authenticated TURN and its media allocations |
| One TCP control port per forwarding node, plus approved TCP or UDP ports | Encrypted FRP control and public traffic |

Never expose the Docker socket, dashboard port 7070 or host admin services.
Public port forwards carry the application's protocol. Use the app's own
authentication and encryption. Nodes need outbound connectivity only.

## Start the head

Use a publicly trusted TLS certificate for the relay name. On the host,
set TUBD_DIR to the absolute path used by this installation, and install
copies of the PEM files from the certificate manager. Keep the directory
private, outside all tub folders.

```sh
dir="${TUBD_DIR:?}/.tubd/relay"
install -d -m 700 "$dir"
install -m 600 "$FULLCHAIN" "$dir/fullchain.pem"
install -m 600 "$PRIVATE_KEY" "$dir/privkey.pem"
relay head relay.example.com 203.0.113.12
relay ps
```

Replace the example values. The head runs the broker and HTTPS service in
a second copy of its own image without the Docker socket. It runs coturn
and, when needed, FRP as companion containers. The head can deploy apps
against itself. Arrange a renewal hook to copy both renewed files and run
`relay apply`. Apply recreates companions and interrupts established
connections. When a Tubs update changes the relay, the relay keeps running
its old version until you finish the update in Settings under Updates.
Back up the private relay folder including the SQLite database and keys
together while stopped.

## Connect each node

Use a distinct lowercase node name. On the head, choose one form.

```sh
relay add home
# Or give home TCP control port 7001 and public TCP and UDP 30001,
# each forwarded to port 20001 on home's loopback interface.
relay add home 7001 tcp:30001:20001 udp:30001:20001
```

Check the actual local listening address and port first. The node connector
uses Linux host networking. Routes are protocol:public:local. Repeating add
replaces that node's entire list and preserves its credentials. Use unique
control ports. Changing membership restarts MQTT and drops retained messages. Each node has a separate FRP server with a port allowlist.
Export only to the intended machine. From the head, with shell tracing off,
pipe directly to the node's own Compose project over verified SSH.

```sh
set -o pipefail
relay export home | ssh -T home 'cd /srv/tubs && docker compose exec -T tubd node src/relay/setup.ts join tcp:30001:20001 udp:30001:20001'
```

Pass the exact approved mappings after join. For a node without forwards,
omit both mappings. Never print or paste the bundle. Repeat after changing routes. The node
reads its connection for each deployment. A node with no port forwards
doesn't need a connector container.

## Connect the mesh

Use the existing Tubs mesh head. On the public host proxy only the mesh
client routes to the local Tubs port with a trusted HTTPS certificate.
For example, merge this into an existing host Caddy configuration.

```caddy
relay.example.com {
    @mesh path /hub/v1/* /hub/dl/* /j/*
    handle @mesh {
        reverse_proxy 127.0.0.1:7070
    }
    handle {
        respond 404
    }
}
```

Use each installation's private authenticated API, for example via
`shebang-tubs api METHOD PATH @file`. Read GET /v1/mesh/head first and
preserve the existing mesh unless migration is agreed.

1. On the head PUT /v1/mesh/head with
   `{"kind":"own","host":"relay.example.com","port":51820,"publicUrl":"https://relay.example.com"}`.
   Wait for own.ready. Check the public /hub/dl/SHA256SUMS and confirm
   the public root and /v1/instance do not serve the dashboard or its API.
2. POST /v1/mesh/head/codes with a bounded multi-use code request such as
   `{"uses":10,"ttlMinutes":60}`. Size it for the node's planned tubs.
   Transfer the returned code privately and avoid shell history and logs.
3. On the node PUT /v1/mesh/head with
   `{"kind":"join","server":"https://relay.example.com","code":"<code>"}`.
   On each instance that will run mesh tubs, check existing opt-ins and
   PUT /v1/instance with `{"mesh":true}` to enable them.
   Opt approved tubs in with `shebang-tubs mesh <tub> on`. Refresh the join
   code when it expires or runs out before adding further tubs.
4. Verify mesh peers and traffic between two opted-in tubs. Confirm that
   unrelated tubs remain private. Each mesh membership is separate from
   provisioning and port forwarding.

## Deploy and verify

Use `relay: [mqtt, turn]` in tub.yaml, or request just one. Omit `shebang`.
They share the app environment contract described in the services guide.
Pass the generated variables to the server process in compose.yaml. No
email is provided. No fallback to hosted services occurs.

- Check MQTT_URL over TLS and MQTT_WS_URL over WSS from another network.
  Publish under MQTT_TOPIC_PREFIX, subscribe with a temporary device login
  and verify that another app's topics are denied. Use clean sessions
  without wills. Broker messages and retained state live in memory.
  Device logins default to one hour and last at most 24 hours.
- POST SHEBANG_TURN_URL with the app bearer key, use the returned iceServers
  in a WebRTC test with iceTransportPolicy set to relay, and verify media
  between two networks. Check for a relay candidate on the public IP.
  TURN credentials also default to one hour and last at most 24 hours.
- Test every requested public port from outside, including UDP responses,
  and verify an unassigned port remains closed. Report endpoints, expiry
  and test results without secrets.

## Revoke or roll back

Run `relay remove home` on the head to revoke that node's app keys, MQTT
logins and forwarded ports. Previously issued TURN credentials can work
until expiry. Remove the node's mesh machines and unused join codes on
the mesh head separately. Run `relay down` on the node to stop forwarding.
After migrating its apps, archive its private relay directory securely and
remove it from the active path to forget the connection.

On the head, `relay down` stops the relay companions and retains state.
Use `relay apply` to resume. The mesh stays up until separately changed.
Restore the previous mesh settings and close the corresponding firewall
rules and proxy routes when retiring the head.

## Dashboard setup

Open Fleet → Network for the mesh, and Settings → App services for MQTT, TURN and
Port relay. Press a service to see its apps and where it runs. A private head hosts MQTT and TURN together. Each tub selects
the services it uses through `relay: [mqtt, turn]` in tub.yaml. A change
of provider applies on the next deployment. Explicit `shebang:` requests
keep using the connected account.

- **Host here** uses the DNS name, public IPv4 and TLS files described
  above. Add a node under Port relay. Leave the control port and mappings
  empty for MQTT and TURN alone. Saving replaces the named node’s grants.
- **Another head** reviews an invitation staged on this host. To stage one,
  run the following on the head after setting up the relay command above.
  Replace the SSH destination, project directory and node name as needed.
  Keep shell tracing off.

```sh
set -o pipefail
relay export home | ssh -T home 'cd /srv/tubs && docker compose exec -T tubd sh -ec '\''umask 077
dir="$TUBD_DIR/.tubd/relay"
mkdir -p "$dir"
tmp=$(mktemp "$dir/pending.XXXXXX")
cat > "$tmp"
test -s "$tmp"
mv "$tmp" "$dir/pending.json"'\'''
```

  Refresh Relay, check the host and each public-to-local mapping, then
  select Join head. Tubs checks the invitation against the reviewed copy.
  The dashboard never receives the transport or provisioning keys.

- **Shebang relay** requires a connected beta account with services enabled.
  For TCP and UDP, connect a tubs.dev address in Web addresses first.
  Choose a tub with an ungated public main service and a container port.
  The relay assigns an external port. Raw TCP and UDP connections bypass
  HTTP authentication, so the destination must handle its own access checks.
  Port mappings are independent of the MQTT and TURN provider selection.
  Remove unwanted mappings before retiring a tub or changing its access.

## Find a head on your Shebang account

Sign in with Shebang on both instances. With the default Shebang issuer and
services endpoint, Tubs registers the instance name and its relay DNS name
(if hosting) to that account. The local directory key is separate from a
services subscription. No beta access is required. Unlinking the account
stops discovery. Remove any existing grants separately on the head.

### Shebang Connect

In Settings → Your account → Shebang services, enable Shebang Connect on the head and
the instance joining it. Each lists its name, picture and available
heads on the same account. In App services, press Set up on MQTT or TURN → Another Tubs,
select the connected head and press Connect. Leave the head running.
It checks for connections every five seconds, even with the dashboard closed,
and encrypts the relay credentials for the joining instance. Adding a node
can briefly reconnect the broker. No TCP or UDP port is granted.

Use Manage devices to open your account at https://auth.shebang.pro/account.
Turn off Connect to hide the instance and prevent new automatic joins.
Remove existing nodes separately on the head. Mesh membership is independent
and still uses a mesh code.

### Connect codes for another owner

Both owners turn on Shebang Connect in Settings → Shebang services. On a
private head, open Fleet → Sharing → New share. Select services, set
limits and send the code privately to one friend. It works once and expires
after 15 minutes. Create another share for each additional friend.

- MQTT and TURN share a host. Limit simultaneous MQTT clients and TURN
  credentials issued per UTC hour separately. Each friend's card shows
  current MQTT clients, messages since broker restart, TURN sessions and
  credentials issued this hour. TURN sessions are read from coturn's
  authenticated loopback console inside its container. Never expose the
  console port. Unavailable measurements appear as unavailable.
- For Web address, choose a connected Cloudflare zone or a managed proxy
  on the edge network. Set a limit of 1–50 subdomains. Each address accepts
  up to 20 concurrent connections by default. Set wildcard DNS to your
  proxy if you manage DNS yourself.
- On the receiving instance, Web addresses lists the
  shared domain, the owner's photo and the number of addresses used.
  In the tub's Services, choose Put online or Add address, select that
  domain and enter a subdomain. Pause keeps the name. Removing the address
  frees the slot. You can also reserve names in Sharing. For an older fixed-name share, edit it and save a
  subdomain limit to enable this feature.
- Visitors use normal HTTPS. The owner's web ingress sends requests through
  the owner's broker and an authenticated outbound connection from the
  friend's instance. DNS credentials stay on the owner’s machine. Only share
  with trusted friends. The owner can see traffic and cookies scoped to the
  parent domain may reach apps on other subdomains.
- Port relay forwards TCP or UDP. TCP limits count connections and UDP
  limits count peers. Allow the assigned port through the
  firewall. Web addresses need no additional public ports.

On the receiving instance, enter the code in Sharing or under Another Tubs
in the service's setup. For web or port forwarding, open Sharing, select an ungated
public tub and publish it. For TCP or UDP also choose its container port.
The dashboard must be able to reach the tub on the edge network.

The owner can edit or revoke each grant in Sharing. The head renews access
through Connect and stops serving guests when its lease expires. Already
issued TURN credentials can remain valid until they expire.

### Join another of your machines

Open Settings → App services. Press Set up on MQTT or TURN, choose Another
Tubs, select a head and press Connect.

Signing both machines in to the same Shebang account is the approval.
Connecting takes seconds with Shebang Connect on at both ends, otherwise about
30 seconds. On a head with an older Tubs version, approve the matching
six-character request code in its App services within 15 minutes.

Node credentials are encrypted for the joining machine. Adding a node can
briefly interrupt the MQTT broker. No TCP or UDP ports are granted. Press
Revoke on the head to remove a machine.

The directory hides machines with Shebang Connect switched off and machines
that have not checked in for five minutes. For other accounts, use a Connect
code. For private installations, choose Use SSH and follow the SSH invitation
instructions above.

## Service switches

Mesh has its switch in Fleet → Network. MQTT, TURN and Port relay have theirs
in Settings → App services. A private head applies MQTT and TURN changes to all its nodes.
A remote client controls which services its next deployment can request with
`relay:`. Existing remote credentials and explicit `shebang:` requests are
unchanged. Turning off Port relay stops forwarding while retaining the
mappings. Web addresses continue to use the hosted connector.

## Setup and connected apps

Press Set up on a service and choose where it runs: Shebang when eligible,
This machine, or Another Tubs for one of your account's available heads. For a
private installation, open Use SSH under Another Tubs. Mesh heads advertise
their HTTPS dashboard address and still require a join code. A head shares
its instance name, picture and service address with the account directory.

After setup, use Configure to edit hosting and Apps to review this instance's
access. Removing access keeps the tub installed. A hosted relay app has one
credential for MQTT and TURN, so revoking it removes both grants. A private
relay can revoke them separately. Already issued TURN credentials may last
until expiry. Remove the service from the tub's relay declaration to keep
the next deployment from asking for access again. Private port forwards are
listed by node and port because they can target processes outside Tubs.
