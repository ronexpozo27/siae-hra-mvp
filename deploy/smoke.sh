#!/usr/bin/env bash
set -euo pipefail

base=${1:?Indica la URL del servicio}
base=${base%/}
[[ "$base" == https://* || "$base" == http://127.0.0.1:* ]]

request=(curl --silent --show-error --max-time 12 --retry 4 --retry-delay 2)
"${request[@]}" --fail "$base/healthz" | jq -e '.status == "ok"' >/dev/null
"${request[@]}" --fail "$base/readyz" | jq -e '.status == "ready" and .postgres == true and .redis == true' >/dev/null
"${request[@]}" --fail "$base/" | grep -i '<app-root' >/dev/null
status=$("${request[@]}" --output /dev/null --write-out '%{http_code}' "$base/api/v1/auth/me")
[[ "$status" == 401 ]]
