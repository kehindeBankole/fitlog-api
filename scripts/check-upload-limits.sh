#!/bin/zsh
# Checks that R2 enforces the size and type a presigned upload URL was signed for.
# Usage: FITLOG_TOKEN=<session token> scripts/check-upload-limits.sh https://fitlog-api.bankolek1.workers.dev
# The token is read from the environment so it never appears in shell history or process lists.
# Leaves one 3-byte unattached object, which the daily sweep deletes after 24 hours.
API=${1:?base url}
: ${FITLOG_TOKEN:?set FITLOG_TOKEN}
check() { [[ "$2" == "$3" ]] && print "ok    $1 ($3)" || print "FAIL  $1: expected $2, got $3"; }

slots=$(curl -s -X POST "$API/uploads" -H "Authorization: Bearer $FITLOG_TOKEN" -H 'content-type: application/json' -d '{"photoBytes":3}')
url=$(print -r -- "$slots" | python3 -c 'import sys,json; print(json.load(sys.stdin)["photo"]["uploadUrl"])') || { print "FAIL  POST /uploads: $slots"; exit 1; }
put() { curl -s -o /dev/null -w '%{http_code}' -X PUT "$url" -H "Content-Type: $1" --data-binary "$2"; }

check "bigger file refused" 403 "$(put image/jpeg abcd)"
check "smaller file refused" 403 "$(put image/jpeg ab)"
check "other type refused" 403 "$(put image/png abc)"
check "signed size and type accepted" 200 "$(put image/jpeg abc)"
check "old request shape refused" 400 "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$API/uploads" -H "Authorization: Bearer $FITLOG_TOKEN" -H 'content-type: application/json' -d '{"itemImages":1}')"
