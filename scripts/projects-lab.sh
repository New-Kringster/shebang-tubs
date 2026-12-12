#!/usr/bin/env bash
# Projects lab: one project across two instances on one mesh head, end to end, on a real host.
#
#   HEAD_API=http://127.0.0.1:7071 HEAD_KEY=/path/testtub/.tubd/api-key HEAD_PREFIX=testtub- \
#   JOIN_API=http://127.0.0.1:7072 JOIN_KEY=/path/office/.tubd/api-key JOIN_PREFIX=officetub- \
#   scripts/projects-lab.sh
#
# The head instance runs its own mesh head with the mesh on (see mesh-head-lab.sh). The lab:
#   1. joins the second instance to the head with a multi-use code and switches its mesh on;
#   2. deploys labnotes-web on the head (a web app) and labnotes-db on the second instance (no
#      public service: it joins the mesh through its first service), both with project: labnotes;
#   3. checks each instance lists the project with both parts, the right one here;
#   4. checks web reaches db, and db reaches web, by tub name alone over the mesh;
#   5. takes project: out of db's tub.yaml and checks web no longer resolves it by that name;
#   6. deletes both tubs and leaves the second instance's mesh as it found it.
# JOIN_SERVER: where the second instance reaches the head, when not at its public address.
# Key files are read with sudo and never printed. Codes stay in variables and never print.
set -uo pipefail

: "${HEAD_API:?}" "${HEAD_KEY:?}" "${JOIN_API:?}" "${JOIN_KEY:?}"
HEAD_PREFIX=${HEAD_PREFIX:-}
JOIN_PREFIX=${JOIN_PREFIX:-}
P=labnotes
fails=0
pass() { printf 'PASS %s\n' "$1"; }
fail() { printf 'FAIL %s\n' "$1"; fails=$((fails + 1)); }
json() { python3 -c "import json,sys; d=json.load(sys.stdin); print($1)"; }

call() { # call API KEYFILE METHOD PATH [JSON | @zipfile]
  local k; k=$(sudo -n cat "$2") || { echo 'cannot read the key file' >&2; return 1; }
  if [ "${5:-}" != "" ] && [ "${5:0:1}" = @ ]; then curl -s -X "$3" -H "authorization: Bearer $k" -H 'content-type: application/zip' --data-binary "$5" "$1$4"
  elif [ -n "${5:-}" ]; then curl -s -X "$3" -H "authorization: Bearer $k" -H 'content-type: application/json' -d "$5" "$1$4"
  else curl -s -X "$3" -H "authorization: Bearer $k" "$1$4"; fi
}
head_() { call "$HEAD_API" "$HEAD_KEY" "$@"; }
join_() { call "$JOIN_API" "$JOIN_KEY" "$@"; }

# A tub's container for one service, from its compose project (<prefix><tub>).
container() { docker ps --filter "label=com.docker.compose.project=$1$2" --filter "label=com.docker.compose.service=$3" --format '{{.Names}}' | head -1; }

wait_sync() { # wait_sync head_|join_
  for _ in $(seq 1 60); do
    [ "$($1 GET /v1/instance | json 'd["mesh"]["sync"]["running"]')" = False ] && return 0
    sleep 3
  done
  return 1
}

# until COMMAND: tries for up to 3 minutes.
until_ok() { for _ in $(seq 1 60); do "$@" >/dev/null 2>&1 && return 0; sleep 3; done; return 1; }

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# A tub zip: compose.yaml and tub.yaml from the arguments.
tubzip() { # tubzip NAME COMPOSE TUBYAML
  mkdir -p "$work/$1"
  printf '%s\n' "$2" >"$work/$1/compose.yaml"
  printf '%s\n' "$3" >"$work/$1/tub.yaml"
  (cd "$work/$1" && rm -f ../"$1".zip && zip -q ../"$1".zip compose.yaml tub.yaml)
  echo "$work/$1.zip"
}

# 1. The second instance joins the head.
public=${JOIN_SERVER:-$(head_ GET /v1/mesh/head | json 'd["choice"]["publicUrl"]')}
made=$(head_ POST /v1/mesh/head/codes '{"network":"tubs","uses":5,"ttlMinutes":15}')
code=$(echo "$made" | json 'd["code"]'); codeid=$(echo "$made" | json 'd["id"]'); unset made
body=$(CODE="$code" SERVER="$public" python3 -c 'import json,os; print(json.dumps({"kind":"join","server":os.environ["SERVER"],"code":os.environ["CODE"]}))')
unset code
join_ PUT /v1/mesh/head "$body" >/dev/null; unset body
join_ PUT /v1/instance '{"mesh":true}' >/dev/null
wait_sync join_ && pass "second instance joined the head at $public" || fail "second instance joined the head"

# 2. One part on each instance.
web=$(tubzip "$P-web" 'services:
  web:
    image: nginx:1.27-alpine' "name: $P-web
public: { service: web, port: 80 }
project: $P")
db=$(tubzip "$P-db" 'services:
  db:
    image: nginx:1.27-alpine' "name: $P-db
project: $P")
head_ PUT "/v1/tubs/$P-web?wait=true" "@$web" | json 'd.get("ok", d.get("error", d))' | sed 's/^/  head deploy: /'
join_ PUT "/v1/tubs/$P-db?wait=true" "@$db" | json 'd.get("ok", d.get("error", d))' | sed 's/^/  second deploy: /'
wait_sync head_; wait_sync join_

# 3. Both instances list the project with both parts.
both() { # both API_FN: the project lists web and db, each place right
  $1 GET "/v1/projects/$P" | json "sorted((p['part'], p['here']) for p in d['parts'])==sorted([('$P-web', $2), ('$P-db', $3)]) and all(p.get('machine') for p in d['parts'])" | grep -q True
}
if until_ok both head_ True False; then pass "the head's instance lists both parts, web here and db elsewhere"
else fail "head lists both parts: $(head_ GET /v1/projects/$P)"; fi
if until_ok both join_ False True; then pass "the second instance lists both parts, db here and web elsewhere"
else fail "second instance lists both parts: $(join_ GET /v1/projects/$P)"; fi

# 4. By tub name alone, both ways (the main service shares its sidecar's network and names).
cw=$(container "$HEAD_PREFIX" "$P-web" web)
cd_=$(container "$JOIN_PREFIX" "$P-db" db)
if until_ok docker exec "$cw" wget -q -T 5 -O /dev/null "http://$P-db/"; then pass "web on the head reaches db on the second instance as http://$P-db/"
else fail "web reaches db by tub name"; fi
if until_ok docker exec "$cd_" wget -q -T 5 -O /dev/null "http://$P-web/"; then pass "db on the second instance reaches web on the head as http://$P-web/"
else fail "db reaches web by tub name"; fi

# 5. Out of the project: the name goes (the machine name stays).
db2=$(tubzip "$P-db" 'services:
  db:
    image: nginx:1.27-alpine' "name: $P-db
public: { service: db, port: 80 }")
join_ PUT "/v1/tubs/$P-db?wait=true" "@$db2" >/dev/null
gone() { ! docker exec "$cw" nslookup "$P-db" 127.77.0.53 >/dev/null 2>&1; }
if until_ok gone; then pass "out of the project, $P-db no longer answers by its tub name"
else fail "the name goes when the part leaves the project"; fi

# 6. Clean up: both tubs, the second instance back on shebang's (off), the code.
head_ DELETE "/v1/tubs/$P-web?confirm=$P-web" >/dev/null
join_ DELETE "/v1/tubs/$P-db?confirm=$P-db" >/dev/null
join_ PUT /v1/instance '{"mesh":false}' >/dev/null
wait_sync join_
join_ PUT /v1/mesh/head '{"kind":"shebang"}' >/dev/null
head_ DELETE "/v1/mesh/head/codes/$codeid" >/dev/null

echo "$fails failed"
[ "$fails" -eq 0 ]
