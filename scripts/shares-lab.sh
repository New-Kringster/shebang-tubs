#!/usr/bin/env bash
# Shares lab: one project's shared volume across two instances on one mesh head, end to end, on a
# real host (Plan F4).
#
#   HEAD_API=http://127.0.0.1:7071 HEAD_KEY=/path/testtub/.tubd/api-key HEAD_PREFIX=testtub- \
#   JOIN_API=http://127.0.0.1:7072 JOIN_KEY=/path/office/.tubd/api-key JOIN_PREFIX=officetub- \
#   JOIN_SERVER=http://172.17.0.1:7073 scripts/shares-lab.sh
#
# The head instance runs its own mesh head with the mesh on (see mesh-head-lab.sh). The lab:
#   1. joins the second instance to the head with a multi-use code and switches its mesh on;
#   2. deploys labshare-a on the head and labshare-b on the second instance, both in project
#      labshare with shared: { uploads: {} }: the head's instance becomes the home (store
#      labshare-s3), the second gets a gateway (labshare-s3gw);
#   3. checks each volume is the rclone plugin's, and a file written on each instance is read on
#      the other, through the mount and through S3 with the env vars;
#   4. checks a machine outside the project can't read the share's key from the head;
#   5. stops the store: the second instance's redeploy is refused, naming the home;
#   6. checks deleting a part keeps the files, and shares delete is refused while a part mounts them;
#   7. deletes everything and leaves the second instance's mesh as it found it.
# Every wait is capped (CAP seconds, default 180), so a broken step fails instead of hanging.
# Key files are read with sudo and never printed; nor are codes, tokens or S3 keys.
set -uo pipefail

: "${HEAD_API:?}" "${HEAD_KEY:?}" "${JOIN_API:?}" "${JOIN_KEY:?}"
HEAD_PREFIX=${HEAD_PREFIX:-}
JOIN_PREFIX=${JOIN_PREFIX:-}
CAP=${CAP:-180}
P=labshare
fails=0
pass() { printf 'PASS %s\n' "$1"; }
fail() { printf 'FAIL %s\n' "$1"; fails=$((fails + 1)); }
json() { python3 -c "import json,sys; d=json.load(sys.stdin); print($1)"; }

call() { # call API KEYFILE METHOD PATH [JSON | @zipfile]
  local k; k=$(sudo -n cat "$2") || { echo 'cannot read the key file' >&2; return 1; }
  if [ "${5:-}" != "" ] && [ "${5:0:1}" = @ ]; then curl -s -m 600 -X "$3" -H "authorization: Bearer $k" -H 'content-type: application/zip' --data-binary "$5" "$1$4"
  elif [ -n "${5:-}" ]; then curl -s -m 600 -X "$3" -H "authorization: Bearer $k" -H 'content-type: application/json' -d "$5" "$1$4"
  else curl -s -m 600 -X "$3" -H "authorization: Bearer $k" "$1$4"; fi
}
head_() { call "$HEAD_API" "$HEAD_KEY" "$@"; }
join_() { call "$JOIN_API" "$JOIN_KEY" "$@"; }

container() { docker ps --filter "label=com.docker.compose.project=$1$2" --filter "label=com.docker.compose.service=$3" --format '{{.Names}}' | head -1; }

# until_ok COMMAND: tries every 2 s for up to CAP seconds.
until_ok() { local end=$(( $(date +%s) + CAP )); while [ "$(date +%s)" -lt "$end" ]; do "$@" >/dev/null 2>&1 && return 0; sleep 2; done; return 1; }

synced() { [ "$($1 GET /v1/instance | json 'd["mesh"]["sync"]["running"]')" = False ]; }
wait_sync() { until_ok synced "$1"; }

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

tubzip() { # tubzip NAME COMPOSE TUBYAML
  mkdir -p "$work/$1"
  printf '%s\n' "$2" >"$work/$1/compose.yaml"
  printf '%s\n' "$3" >"$work/$1/tub.yaml"
  (cd "$work/$1" && rm -f ../"$1".zip && zip -q ../"$1".zip compose.yaml tub.yaml)
  echo "$work/$1.zip"
}
# A part: rclone's image as the app (a shell, and an S3 client for the env vars), uploads at /data.
part() { tubzip "$P-$1" 'services:
  app:
    image: rclone/rclone:1.69
    entrypoint: ["sleep", "infinity"]
    volumes:
      - uploads:/data
volumes:
  uploads: {}' "name: $P-$1
project: $P
${2:-shared:
  uploads: {}}"; }
deployed() { echo "$1" | python3 -c 'import json,sys; d=json.load(sys.stdin); print("ok" if d.get("name") else d.get("error", d))'; }
# S3 through the env vars, inside a part: cat KEY from the bucket's uploads folder. (rclone's inline
# :s3,endpoint=...: form breaks on the endpoint's colon, so the remote is set up from the env.)
# Every docker exec is capped too: until_ok checks its deadline only between tries.
s3cat() { timeout 30 docker exec "$1" sh -c 'export RCLONE_CONFIG_G_TYPE=s3 RCLONE_CONFIG_G_PROVIDER=Other RCLONE_CONFIG_G_ENDPOINT="$S3_ENDPOINT" RCLONE_CONFIG_G_ACCESS_KEY_ID="$S3_ACCESS_KEY_ID" RCLONE_CONFIG_G_SECRET_ACCESS_KEY="$S3_SECRET_ACCESS_KEY" RCLONE_CONFIG_G_REGION="$S3_REGION" RCLONE_CONFIG_G_FORCE_PATH_STYLE=true; R="rclone -q --contimeout 5s --timeout 10s --retries 1"; $R cat "G:$S3_BUCKET/uploads/'"$2"'"'; }
s3put() { timeout 30 docker exec "$1" sh -c 'export RCLONE_CONFIG_G_TYPE=s3 RCLONE_CONFIG_G_PROVIDER=Other RCLONE_CONFIG_G_ENDPOINT="$S3_ENDPOINT" RCLONE_CONFIG_G_ACCESS_KEY_ID="$S3_ACCESS_KEY_ID" RCLONE_CONFIG_G_SECRET_ACCESS_KEY="$S3_SECRET_ACCESS_KEY" RCLONE_CONFIG_G_REGION="$S3_REGION" RCLONE_CONFIG_G_FORCE_PATH_STYLE=true; R="rclone -q --contimeout 5s --timeout 10s --retries 1"; echo '"$3"' | $R rcat "G:$S3_BUCKET/uploads/'"$2"'"'; }
has() { [ "$(timeout 30 docker exec "$1" cat "/data/$2" 2>/dev/null)" = "$3" ]; }
has_s3() { [ "$(s3cat "$1" "$2" 2>/dev/null)" = "$3" ]; }

# Preconditions: the head's instance runs its own head with the mesh on.
[ "$(head_ GET /v1/instance | json 'd["mesh"]["on"]')" = True ] || { echo "the head instance's mesh is off"; exit 2; }
home=$(head_ GET /v1/instance | json 'd.get("name") or d.get("dashboard",{}).get("name","")')

# 1. The second instance joins the head.
public=${JOIN_SERVER:-$(head_ GET /v1/mesh/head | json 'd["choice"]["publicUrl"]')}
made=$(head_ POST /v1/mesh/head/codes '{"network":"tubs","uses":8,"ttlMinutes":30}')
code=$(echo "$made" | json 'd["code"]'); codeid=$(echo "$made" | json 'd["id"]'); unset made
body=$(CODE="$code" SERVER="$public" python3 -c 'import json,os; print(json.dumps({"kind":"join","server":os.environ["SERVER"],"code":os.environ["CODE"]}))')
unset code
join_ PUT /v1/mesh/head "$body" >/dev/null; unset body
join_ PUT /v1/instance '{"mesh":true}' >/dev/null
wait_sync join_ && pass "second instance joined the head at $public" || fail "second instance joined the head"

# 2. One part on each instance; the head's instance deploys first, so it is the home.
a=$(part a); b=$(part b)
r=$(head_ PUT "/v1/tubs/$P-a?wait=true" "@$a"); [ "$(deployed "$r")" = ok ] && pass "labshare-a deployed on the head's instance" || fail "deploy a: $(deployed "$r")"
r=$(join_ PUT "/v1/tubs/$P-b?wait=true" "@$b"); [ "$(deployed "$r")" = ok ] && pass "labshare-b deployed on the second instance" || fail "deploy b: $(deployed "$r")"
head_ GET /v1/shares | json "[(s['project'], s.get('store'), s.get('here'), s.get('online')) for s in d]" | grep -q "('$P', '$P-s3', True, True)" \
  && pass "the head's instance holds the files in $P-s3, and the head hears from it" || fail "home shares: $(head_ GET /v1/shares)"
join_ GET /v1/shares | json "[(s['project'], s.get('gateway'), s.get('here'), s.get('home')) for s in d]" | grep -q "('$P', '$P-s3gw', False, '$home')" \
  && pass "the second instance reaches them through $P-s3gw, naming $home as the home" || fail "second shares: $(join_ GET /v1/shares)"

ca=$(container "$HEAD_PREFIX" "$P-a" app); cb=$(container "$JOIN_PREFIX" "$P-b" app)
for x in "a:$HEAD_PREFIX" "b:$JOIN_PREFIX"; do
  drv=$(docker volume inspect -f '{{.Driver}}' "${x#*:}$P-${x%%:*}_uploads" 2>/dev/null)
  [ "$drv" = rclone:latest ] || [ "$drv" = rclone ] && pass "$P-${x%%:*}'s uploads is the rclone plugin's" || fail "$P-${x%%:*}'s uploads driver: ${drv:-none}"
done

# 3. Both ways, through the mount and through S3.
stamp=$(date +%s)
docker exec "$ca" sh -c "echo from-a-$stamp > /data/from-a.txt"
docker exec "$cb" sh -c "echo from-b-$stamp > /data/from-b.txt"
until_ok has "$cb" from-a.txt "from-a-$stamp" && pass "a file written on the home is read on the second instance, through the mount" || fail "b reads a's file through the mount"
until_ok has "$ca" from-b.txt "from-b-$stamp" && pass "a file written on the second instance is read on the home, through the mount" || fail "a reads b's file through the mount"
until_ok has_s3 "$cb" from-a.txt "from-a-$stamp" && pass "the second instance reads the home's file through S3 (S3_ENDPOINT over the mesh)" || fail "b reads a's file through S3"
until_ok has_s3 "$ca" from-b.txt "from-b-$stamp" && pass "the home reads the second instance's file through S3" || fail "a reads b's file through S3"
s3put "$cb" by-s3.txt "s3-$stamp" >/dev/null 2>&1
until_ok has "$ca" by-s3.txt "s3-$stamp" && pass "a file put through S3 on the second instance shows in the home's mount" || fail "a sees b's S3 upload in its mount"

# 4. A machine outside the project can't read the share's key from the head.
outsider=$(tubzip "$P-x" 'services:
  web:
    image: nginx:1.27-alpine' "name: $P-x
public: { service: web, port: 80 }")
join_ PUT "/v1/tubs/$P-x?wait=true" "@$outsider" >/dev/null
wait_sync join_
tok_ok() { sudo -n python3 -c "import json; json.load(open('/home/braven-agents/officetub/.tubd/mesh/$P-x/state.json'))['token']" >/dev/null 2>&1; }
until_ok tok_ok
status=$(sudo -n python3 -c "
import json,urllib.request
t=json.load(open('/home/braven-agents/officetub/.tubd/mesh/$P-x/state.json'))['token']
r=urllib.request.Request('$HEAD_API/hub/v1/node/share', headers={'authorization':'Bearer '+t})
try: print(urllib.request.urlopen(r, timeout=10).status)
except urllib.error.HTTPError as e: print(e.code)
" 2>/dev/null)
[ "$status" = 409 ] && pass "a machine outside the project is refused the share (409)" || fail "outsider reading the share answered ${status:-nothing}"
[ "$(docker exec "$(container "$JOIN_PREFIX" "$P-x" web)" env | grep -c '^S3_')" = 0 ] && pass "a tub outside the project gets no S3 settings" || fail "outsider has S3 settings"

# 5. The store stopped: the second instance's redeploy is refused, naming the home.
head_ POST "/v1/tubs/$P-s3/stop" >/dev/null
offline() { join_ GET /v1/shares | json "[s.get('online') for s in d if s['project']=='$P']" | grep -q False; }
CAP=300 until_ok offline && pass "with the store stopped, the head says it is offline" || fail "the store never showed offline: $(join_ GET /v1/shares)"
r=$(join_ PUT "/v1/tubs/$P-b?wait=true" "@$b")
echo "$r" | json 'd.get("error","")' | grep -q "live on $home, which the mesh head can't reach" && pass "the redeploy is refused, naming $home" || fail "redeploy with the home offline: $(deployed "$r")"
head_ POST "/v1/tubs/$P-s3/start" >/dev/null
back() { join_ GET /v1/shares | json "[s.get('online') for s in d if s['project']=='$P']" | grep -q True; }
CAP=300 until_ok back && pass "the store started again, the head hears from it" || fail "store back online"

# 6. Deleting a part keeps the files; shares delete waits until no part mounts them.
r=$(join_ DELETE "/v1/shares/$P?confirm=$P"); echo "$r" | json 'd.get("error","")' | grep -q "still mount" && pass "shares delete on the second instance is refused while $P-b mounts the files" || fail "share delete with a part: $r"
join_ DELETE "/v1/tubs/$P-b?confirm=$P-b" >/dev/null
until_ok has "$ca" from-b.txt "from-b-$stamp" && pass "deleting $P-b keeps its files in the bucket" || fail "files kept after deleting b"
r=$(join_ DELETE "/v1/shares/$P?confirm=$P"); echo "$r" | json "d.get('deleted')" | grep -q "$P-s3gw" && pass "shares delete on the second instance removes only its gateway" || fail "gateway delete: $r"
until_ok has "$ca" from-a.txt "from-a-$stamp" && pass "the files are still on the home" || fail "files on the home after the gateway went"
r=$(head_ DELETE "/v1/tubs/$P-s3?confirm=$P-s3"); echo "$r" | json 'd.get("error","")' | grep -q "shares delete" && pass "the store can't be deleted as a plain tub" || fail "plain delete of the store: $r"

# 7. Clean up: parts, the share, the outsider, the second instance's mesh, the code.
head_ DELETE "/v1/tubs/$P-a?confirm=$P-a" >/dev/null
r=$(head_ DELETE "/v1/shares/$P?confirm=$P"); echo "$r" | json "d.get('forgotten')" | grep -q True && pass "shares delete on the home removes the store and the head forgets the share" || fail "home share delete: $r"
join_ DELETE "/v1/tubs/$P-x?confirm=$P-x" >/dev/null
[ "$(head_ GET /v1/shares | json 'len(d)')" = 0 ] && [ "$(join_ GET /v1/shares | json 'len(d)')" = 0 ] && pass "no shares left on either instance" || fail "shares left: $(head_ GET /v1/shares) $(join_ GET /v1/shares)"
join_ PUT /v1/instance '{"mesh":false}' >/dev/null
wait_sync join_
join_ PUT /v1/mesh/head '{"kind":"shebang"}' >/dev/null
head_ DELETE "/v1/mesh/head/codes/$codeid" >/dev/null

echo "$fails failed"
[ "$fails" -eq 0 ]
