# Virtual networking in tubd 0.63

Use CLI 0.52 with an owner or authorized settings key on the controller that hosts the mesh head. Networks are routed WireGuard segments. They do not carry Ethernet broadcasts or 802.1Q tags. Rules apply to mesh addresses only. Review published host ports, public URLs and Docker networks separately.

## Connect only the services that need it

Pairing a worker gives the controller management access. It does not attach the worker’s apps. A local job can stay off mesh even when its worker is paired and mesh is enabled.

1. Run `tubs network` on the head to see the block, available networks, nodes and rules. Each account has fifteen usable /24s in its /20. The final /24 is reserved for assist. Use an available subnet or choose `auto`. Changing an occupied subnet requires moving its machines first.
2. Create segments before enrolling workloads. For example, run `tubs network set frontend auto restricted` and `tubs network set data auto restricted`. All three CLI modes enforce traffic through the hub for accounting. Restricted requires explicit allowances even within a network. Shared permits connections within the network. Isolated permits internal connections and blocks all rules crossing the boundary.
3. On each worker, choose the same head under Settings → Mesh. Use a join code issued for the intended network. A joined worker uses that code for new app enrollments. For mixed roles, use a restricted staging network with no matching rules and move individual nodes after enrollment. The head’s own apps join the tubs network initially. Review its rules before enrolling.
4. Enable the instance mesh switch. Use `tubs fleet WORKER_ID api mesh-on` for a worker app or `tubs mesh api on` for a local one. Use `tubs fleet WORKER_ID api mesh` or `tubs mesh api` to get its node ID and network. Move an enrolled node with `tubs network move NODE_ID frontend`. Moving changes the IP on the next client refresh. Prefer mesh DNS names.
5. Run `tubs network allow frontend node:pg 5432/tcp` to add a directional allowance to the machine named pg. Replies are allowed. UDP, reverse connections and ping need their own allowances. Use the actual node names from `tubs network`. Rules are additive. Earlier non-strict rules implicitly allow ping. A rule using a bare port permits TCP and UDP.
6. Use `tubs network check api pg tcp 5432` to evaluate policy. This checks the configured policy, independent of service health or agent propagation. Check actual connectivity after changes.
7. Run `tubs network traffic` for live rates, including direct links. Supply an ISO timestamp to aggregate hub flows started since then, for example `tubs network traffic 2026-12-14T00:00:00Z`. Byte totals include completed connections and logged denied attempts. Open connections appear in the active count. Results include at most 1,000 groups and flag truncation.
8. Revoke an allowance with `tubs network revoke RULE_ID`. Detach an app with `tubs fleet WORKER_ID api mesh-off` or `tubs mesh api off`. Remove an unused segment with `tubs network remove data --confirm data`.

The hub API uses /v1/hub on Shebang Services and /v1/mesh/head on tubd. See [the generated API](api.md) for actions. For strict port matching when replacing a ruleset, include strict set to true on each rule. A legacy editor that omits this field preserves strict matching on unchanged selectors and ports.
