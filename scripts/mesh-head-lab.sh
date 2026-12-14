#!/usr/bin/env bash
# Mesh head lab: checks a tubs instance that runs its own mesh head, end to end, on a real host.
#
#   HEAD_API=http://127.0.0.1:7071 HEAD_KEY=/path/.tubd/api-key HEAD_PREFIX=testtub- scripts/mesh-head-lab.sh
#
# The head instance must already be on its own head (Settings > Mesh, or PUT /v1/mesh/head
# {kind:'own', ...}) with the mesh on and at least two tubs on it. The lab then checks:
#   1. the head is on and its agent container runs;
#   2. two of its tubs reach each other by name;
#   3. a machine on a network of its own joins with a single-use code through the published UDP
#      port, reaches a tub by name, and is cut off when the owner removes it;
#   4. (with JOIN_API, JOIN_KEY, JOIN_PREFIX and a running tub JOIN_TUB there) a second instance
#      joins the head with a multi-use code, its tub and the head's tubs reach each other both
#      ways, and switching its mesh off takes its machine off the head again.
# Key files are read with sudo and never printed. Codes stay in variables and never print.
set -uo pipefail

: "${HEAD_API:?HEAD_API: the head instance's API, e.g. http://127.0.0.1:7071}"
: "${HEAD_KEY:?HEAD_KEY: the head instance's .tubd/api-key}"
HEAD_PREFIX=${HEAD_PREFIX:-}
fails=0
pass() { printf 'PASS %s\n' "$1"; }
fail() { printf 'FAIL %s\n' "$1"; fails=$((fails + 1)); }
json() { python3 -c "import json,sys; d=json.load(sys.stdin); print($1)"; }

call() { # call API KEYFILE METHOD PATH [JSON]
  local k; k=$(sudo -n cat "$2") || { echo 'cannot read the key file' >&2; return 1; }
  if [ -n "${5:-}" ]; then curl -s -X "$3" -H "authorization: Bearer $k" -H 'content-type: application/json' -d "$5" "$1$4"
  else curl -s -X "$3" -H "authorization: Bearer $k" "$1$4"; fi
}
head_() { call "$HEAD_API" "$HEAD_KEY" "$@"; }
join_() { call "$JOIN_API" "$JOIN_KEY" "$@"; }

# A tub's mesh sidecar container, from its compose project (<prefix><tub>).
sidecar() {
  docker ps --filter "label=com.docker.compose.project=$1$2" --filter label=com.docker.compose.service=tubd-mesh --format '{{.Names}}' | head -1
}

wait_sync() { # wait_sync head_|join_
  for _ in $(seq 1 60); do
    [ "$($1 GET /v1/instance | json 'd["mesh"]["sync"]["running"]')" = False ] && return 0
    sleep 3
  done
  return 1
}

# 1. The head is on, and its agent runs.
st=$(head_ GET /v1/mesh/head)
if [ "$(echo "$st" | json 'd["choice"]["kind"]=="own" and d["own"]["on"] and d["own"]["ready"] and d["own"].get("agent")=="running"')" = True ]; then
  pass "own head on, agent running ($(echo "$st" | json 'd["own"]["settings"]["endpoint"]'))"
else
  fail "own head on and agent running: $st"
fi
public=$(echo "$st" | json 'd["choice"]["publicUrl"]')

# 2. Two tubs reach each other by name.
mapfile -t tubs < <(head_ GET /v1/mesh | json '"\n".join(n["tub"]+" "+n["dnsName"] for n in d["nodes"] if n.get("tub"))')
if [ "${#tubs[@]}" -lt 2 ]; then
  fail "two tubs on the head (found ${#tubs[@]})"
else
  read -r a _ <<<"${tubs[0]}"; read -r _ bname <<<"${tubs[1]}"
  sa=$(sidecar "$HEAD_PREFIX" "$a")
  if [ -n "$sa" ] && docker exec "$sa" ping -c2 -W3 "$bname" >/dev/null 2>&1; then pass "tub $a reaches $bname"
  else fail "tub $a reaches $bname"; fi
fi

# 3. A machine outside joins with a code through the UDP port, and the owner takes it off.
image=$(docker ps --filter label=com.docker.compose.service=tubd-mesh --filter "name=^$HEAD_PREFIX" --format '{{.Image}}' | head -1)
made=$(head_ POST /v1/mesh/head/codes '{"network":"tubs","name":"lab-outside","ttlMinutes":15}')
code=$(echo "$made" | json 'd["code"]'); codes=$(echo "$made" | json 'd["id"]'); unset made
net=meshlab-outside-$$
docker network create "$net" >/dev/null
docker run -d --name "$net" --network "$net" --cap-add NET_ADMIN --cap-add NET_RAW --entrypoint shebang-mesh \
  -e SHEBANG_MESH_CODE="$code" "$image" up --server "$public" --state /var/lib/shebang-mesh >/dev/null
unset code
target=${bname:-}
for _ in $(seq 1 20); do docker exec "$net" ping -c1 -W2 "$target" >/dev/null 2>&1 && break; sleep 2; done
joined=false
if docker exec "$net" ping -c2 -W3 "$target" >/dev/null 2>&1; then joined=true; pass "outside machine joined and reaches $target"
else fail "outside machine joined and reaches $target ($(docker logs "$net" 2>&1 | tail -2 | tr '\n' ' '))"; fi
port=$(echo "$st" | json 'd["own"]["settings"]["port"]')
hub=$(docker ps --filter "publish=$port/udp" --format '{{.Names}}' | head -1)
gw=$(docker inspect "$hub" --format '{{range .NetworkSettings.Networks}}{{.Gateway}} {{end}}' | awk '{print $1}')
if docker exec "$hub" wg show shm0 endpoints 2>/dev/null | grep -q "	$gw:"; then pass "outside machine came in through the published UDP port (from $gw)"
else fail "outside machine came in through the published UDP port"; fi
id=$(head_ GET /v1/mesh | json 'next((n["id"] for n in d["nodes"] if n["name"]=="lab-outside"), "")')
[ -n "$id" ] && head_ DELETE "/v1/mesh/head/nodes/$id" >/dev/null
for _ in $(seq 1 15); do [ "$(docker inspect -f '{{.State.Running}}' "$net" 2>/dev/null)" = true ] || break; sleep 2; done
if $joined && [ -n "$id" ] && [ "$(docker inspect -f '{{.State.Running}}' "$net" 2>/dev/null)" != true ]; then pass "owner removed it, and it left"
else fail "owner removed it, and it left"; fi
docker rm -f "$net" >/dev/null 2>&1; docker network rm "$net" >/dev/null 2>&1

# 4. A second instance joins with a multi-use code, then leaves.
if [ -n "${JOIN_API:-}" ]; then
  : "${JOIN_KEY:?}" "${JOIN_TUB:?JOIN_TUB: a running tub with a web app on the second instance}"
  JOIN_PREFIX=${JOIN_PREFIX:-}
  made=$(head_ POST /v1/mesh/head/codes '{"network":"tubs","uses":5,"ttlMinutes":15}')
  code=$(echo "$made" | json 'd["code"]'); codes="$codes $(echo "$made" | json 'd["id"]')"; unset made
  body=$(CODE="$code" SERVER="$public" python3 -c 'import json,os; print(json.dumps({"kind":"join","server":os.environ["SERVER"],"code":os.environ["CODE"]}))')
  unset code
  join_ PUT /v1/mesh/head "$body" >/dev/null; unset body
  join_ PUT /v1/instance '{"mesh":true}' >/dev/null
  wait_sync join_
  jname=$(join_ GET /v1/mesh | json "[n['dnsName'] for n in d['nodes'] if n.get('tub')=='$JOIN_TUB'][0]")
  sj=$(sidecar "$JOIN_PREFIX" "$JOIN_TUB")
  if [ -n "$jname" ] && docker exec "${sa:-none}" ping -c2 -W3 "$jname" >/dev/null 2>&1 && docker exec "$sj" ping -c2 -W3 "$bname" >/dev/null 2>&1; then
    pass "second instance's $jname and the head's $bname reach each other"
  else fail "second instance joined and reaches the head's tubs"; fi
  join_ PUT /v1/instance '{"mesh":false}' >/dev/null
  wait_sync join_
  if [ "$(head_ GET /v1/mesh | json "any(n['dnsName']=='$jname' for n in d['nodes'])")" = False ]; then pass "second instance left the head"
  else fail "second instance left the head"; fi
  join_ PUT /v1/mesh/head '{"kind":"shebang"}' >/dev/null
fi

# Codes the lab made and did not use up.
for c in $codes; do head_ DELETE "/v1/mesh/head/codes/$c" >/dev/null; done

echo "$fails failed"
[ "$fails" -eq 0 ]
