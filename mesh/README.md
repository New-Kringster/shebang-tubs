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
