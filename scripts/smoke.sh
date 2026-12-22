#!/usr/bin/env bash
# End-to-end check against a running stack (API + worker): local admin login, workspace, service key, push,
# wiki with ETag, search, isolation, chat. Creates test data in the instance; use a dev or test tenant only.
#   API=http://localhost:3011 ADMIN_USER=admin ADMIN_PASSWORD=… scripts/smoke.sh
set -euo pipefail
API=${API:-http://localhost:3011}
ADMIN_USER=${ADMIN_USER:-admin}
ADMIN_PASSWORD=${ADMIN_PASSWORD:?ADMIN_PASSWORD fehlt}
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
fail() { echo "FEHLER: $*" >&2; exit 1; }
json() { python3 -c "import sys,json;d=json.load(sys.stdin);print($1)"; }
adm() { curl -sf -b "$TMP/cj" -H content-type:application/json -H x-kb-request:1 "$@"; }
expiry() { python3 -c 'import datetime;print((datetime.datetime.now(datetime.timezone.utc)+datetime.timedelta(days=1)).isoformat())'; }

curl -sf "$API/api/health" >/dev/null || fail "API nicht erreichbar: $API"
curl -sf -c "$TMP/cj" -X POST "$API/api/auth/password" -H content-type:application/json -H x-kb-request:1 \
  -d "{\"user\":\"$ADMIN_USER\",\"password\":\"$ADMIN_PASSWORD\"}" >/dev/null || fail "Login lokaler Admin"
echo "ok  Login lokaler Admin"

WS=$(adm -X POST "$API/api/admin/workspaces" -d "{\"name\":\"Smoke $(date +%s)\"}" | json 'd["id"]')
KEY=$(adm -X POST "$API/api/admin/keys" -d "{\"name\":\"smoke\",\"workspaceIds\":[\"$WS\"],\"scopes\":[\"search:read\",\"ingest:write\",\"wiki:read\",\"wiki:write\"],\"expiresAt\":\"$(expiry)\"}" | json 'd["key"]')
K=(-H "authorization: Bearer $KEY")
echo "ok  Workspace und Service-Key"

printf '# Reisekosten\n\nKilometerpauschale 0,30 Euro. Belege innerhalb von 4 Wochen einreichen.\n' > "$TMP/reise.md"
curl -sf -X PUT "$API/api/push/$WS/items/finanzen/reise.md" "${K[@]}" -F "file=@$TMP/reise.md;type=text/markdown" >/dev/null || fail "Push"
[ "$(curl -s -o /dev/null -w '%{http_code}' "$API/api/admin/keys" "${K[@]}")" = 403 ] || fail "Key auf Admin-Route nicht abgelehnt"
echo "ok  Push-API, Key auf Admin-Route abgelehnt"

SPACE=$(adm -X POST "$API/api/wiki/spaces" -d "{\"workspaceId\":\"$WS\",\"name\":\"Smoke\",\"slug\":\"smoke\"}" | json 'd["id"]')
PAGE=$(curl -sf -X POST "$API/api/wiki/spaces/$SPACE/pages" "${K[@]}" -H content-type:application/json -d '{"path":"it/drucker","title":"Drucker","content":"Der Drucker im 2. OG heißt Kyocera-Nord."}')
PID=$(echo "$PAGE" | json 'd["id"]'); ETAG=$(echo "$PAGE" | json 'd["etag"]')
body='{"path":"it/drucker","title":"Drucker","content":"Der Drucker im 2. OG heißt Kyocera-Nord. Toner im Schrank."}'
[ "$(curl -s -o /dev/null -w '%{http_code}' -X PUT "$API/api/wiki/pages/$PID" "${K[@]}" -H content-type:application/json -d "$body")" = 428 ] || fail "PUT ohne If-Match"
[ "$(curl -s -o /dev/null -w '%{http_code}' -X PUT "$API/api/wiki/pages/$PID" "${K[@]}" -H 'if-match: "x"' -H content-type:application/json -d "$body")" = 412 ] || fail "PUT mit falschem ETag"
[ "$(curl -s -o /dev/null -w '%{http_code}' -X PUT "$API/api/wiki/pages/$PID" "${K[@]}" -H "if-match: $ETAG" -H content-type:application/json -d "$body")" = 200 ] || fail "PUT mit ETag"
echo "ok  Wiki mit ETag (428, 412, 200)"

for i in $(seq 1 30); do
  st=$(curl -sf "$API/api/push/$WS/status/finanzen/reise.md" "${K[@]}" | json 'd["status"]')
  [ "$st" = indexed ] && break
  sleep 1
done
[ "$st" = indexed ] || fail "Push nicht indexiert (Status $st) – läuft der Worker?"
hits=$(curl -sf -X POST "$API/api/search" "${K[@]}" -H content-type:application/json -d '{"query":"Kilometerpauschale","limit":3}' | json '",".join(h["title"] for h in d["hits"])')
[[ "$hits" == *Reisekosten* ]] || fail "Suche findet Push-Dokument nicht: $hits"
for i in $(seq 1 30); do
  hits=$(curl -sf -X POST "$API/api/search" "${K[@]}" -H content-type:application/json -d '{"query":"Toner Kyocera","limit":3}' | json '",".join(h["title"] for h in d["hits"])')
  [[ "$hits" == *Drucker* ]] && break
  sleep 1
done
[[ "$hits" == *Drucker* ]] || fail "Suche findet Wiki-Seite nicht: $hits"
echo "ok  Ingest und Suche (Push und Wiki)"

WS2=$(adm -X POST "$API/api/admin/workspaces" -d "{\"name\":\"Smoke fremd $(date +%s)\"}" | json 'd["id"]')
KEY2=$(adm -X POST "$API/api/admin/keys" -d "{\"name\":\"smoke2\",\"workspaceIds\":[\"$WS2\"],\"scopes\":[\"search:read\"],\"expiresAt\":\"$(expiry)\"}" | json 'd["key"]')
n=$(curl -sf -X POST "$API/api/search" -H "authorization: Bearer $KEY2" -H content-type:application/json -d '{"query":"Kilometerpauschale"}' | json 'len(d["hits"])')
[ "$n" = 0 ] || fail "Fremder Workspace sieht Treffer"
echo "ok  Workspace-Isolation"

adm -N -X POST "$API/api/chat" -d "{\"message\":\"Wie hoch ist die Kilometerpauschale?\",\"workspaceId\":\"$WS\"}" | grep '^data: {"type":"finish"' >/dev/null || fail "Chat-Stream"
echo "ok  Chat-Stream"
echo "Alles ok."
