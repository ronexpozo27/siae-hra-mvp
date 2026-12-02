#!/usr/bin/env bash
set -euo pipefail

: "${GCP_PROJECT:?}" "${GCP_REGION:?}" "${ARTIFACT_REPOSITORY:?}" "${RUN_SERVICE:?}" "${MIGRATION_JOB:?}"
: "${GITHUB_REPOSITORY:?}" "${RELEASE_SHA:?}"
[[ "$RELEASE_SHA" =~ ^[a-f0-9]{40}$ ]]

run_flags=(--project "$GCP_PROJECT" --region "$GCP_REGION" --quiet)
registry="$GCP_REGION-docker.pkg.dev"
repository="$registry/$GCP_PROJECT/$ARTIFACT_REPOSITORY/siae-hra"
tagged_image="$repository:$RELEASE_SHA"
candidate_tag=preflight-cd
tagged=0
promoting=0

current_main() {
  gh api "repos/$GITHUB_REPOSITORY/git/ref/heads/main" --jq .object.sha
}

cleanup() {
  local status=$?
  if (( status != 0 && promoting )); then
    echo 'Falló la promoción. Restaurando la asignación de tráfico anterior.' >&2
    if ! gcloud run services update-traffic "$RUN_SERVICE" "${run_flags[@]}" --to-revisions "$previous"; then
      echo "Rollback pendiente. Restaura la asignación anterior: $previous" >&2
    fi
  fi
  if (( tagged )); then
    gcloud run services update-traffic "$RUN_SERVICE" "${run_flags[@]}" --remove-tags "$candidate_tag" ||
      echo 'Quedó pendiente retirar la etiqueta de verificación.' >&2
  fi
}
trap cleanup EXIT

[[ "$(current_main)" == "$RELEASE_SHA" ]]
service=$(gcloud run services describe "$RUN_SERVICE" "${run_flags[@]}" --format=json)
previous=$(jq -er '[.status.traffic[] | select(.percent > 0)]
  | if length > 0 and all(.[]; .revisionName != null)
    then map("\(.revisionName)=\(.percent)") | join(",")
    else error("No se encontró tráfico a una revisión estable") end' <<<"$service")

describe_digest() {
  gcloud artifacts docker images describe "$tagged_image" --project "$GCP_PROJECT" --format='value(image_summary.digest)'
}
digest=$(describe_digest 2>/dev/null || true)
if [[ -z "$digest" ]]; then
  gcloud auth configure-docker "$registry" --quiet
  docker tag "siae-hra:$RELEASE_SHA" "$tagged_image"
  docker push "$tagged_image"
  digest=$(describe_digest)
fi
[[ "$digest" =~ ^sha256:[a-f0-9]{64}$ ]]
image="$repository@$digest"

[[ "$(current_main)" == "$RELEASE_SHA" ]]
gcloud run jobs update "$MIGRATION_JOB" "${run_flags[@]}" --image "$image"
gcloud run jobs execute "$MIGRATION_JOB" "${run_flags[@]}" --wait

tagged=1
gcloud run deploy "$RUN_SERVICE" "${run_flags[@]}" --image "$image" --port 8080 \
  --update-env-vars=IDENTITY_MODE=disabled,IDENTITY_REAL_AUTHORIZED=false \
  --startup-probe=httpGet.path=/readyz,httpGet.port=8080,periodSeconds=6,timeoutSeconds=5,failureThreshold=10 \
  --liveness-probe=httpGet.path=/healthz,httpGet.port=8080,periodSeconds=20,timeoutSeconds=3,failureThreshold=3 \
  --readiness-probe=httpGet.path=/readyz,httpGet.port=8080,periodSeconds=10,timeoutSeconds=5,failureThreshold=3 \
  --no-traffic --tag "$candidate_tag"

service=$(gcloud run services describe "$RUN_SERVICE" "${run_flags[@]}" --format=json)
candidate=$(jq -er --arg tag "$candidate_tag" '.status.traffic[] | select(.tag == $tag) | .url' <<<"$service")
revision=$(jq -er --arg tag "$candidate_tag" '.status.traffic[] | select(.tag == $tag) | .revisionName' <<<"$service")
public_url=$(jq -er '.status.url' <<<"$service")
bash deploy/smoke.sh "$candidate"
[[ "$(current_main)" == "$RELEASE_SHA" ]]

promoting=1
gcloud run services update-traffic "$RUN_SERVICE" "${run_flags[@]}" --to-revisions "$revision=100"
bash deploy/smoke.sh "$public_url"
