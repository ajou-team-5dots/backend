#!/usr/bin/env bash
# Runs ON the backend VM, from /opt/backend/compose (next to compose.yaml). Used by
# .github/workflows/deploy.yml and by hand (docs/DEPLOY.md):
#
#   bash deploy-remote.sh [--login <user>] <image>   pull <image> and start it
#   bash deploy-remote.sh --rollback                  go back to the image deployed before
#
# --login: a GHCR token arrives on stdin (never on the command line, where `ps` would show it);
# the VM logs in for the pull and logs out again. Without it, a previous `docker login ghcr.io`
# on the VM is used.
# The image is never built here. APP_IMAGE goes into compose/.env (that file holds nothing else);
# the secrets in /opt/backend/.env are never touched. If the new image does not become healthy,
# the previous one is started again and the script exits 1.
# No `set -x`: Actions logs are public for this public repo.
set -euo pipefail

DIR=/opt/backend/compose
WAIT_SECONDS=120

log() { printf '[deploy] %s\n' "$*"; }
fail() {
  log "실패: $*"
  exit 1
}

cd "$DIR"
# One deploy at a time on this VM (Actions concurrency does not cover a manual run).
exec 9> "$DIR/.deploy.lock"
flock -n 9 || fail "다른 배포가 진행 중"
[ -f /opt/backend/.env ] || fail "/opt/backend/.env 없음 (DEPLOY.md 2절)"
[ -f compose.yaml ] || fail "compose.yaml 없음"
# Every `docker compose` call below runs here without -f, so compose also merges a VM-only
# compose.override.yaml when one exists (mounts, port tweaks). Deploys copy compose.yaml only and
# never overwrite or delete the override.
if [ -f compose.override.yaml ]; then
  log "compose.override.yaml 함께 적용"
fi

# Starts `image` and waits for the compose healthcheck (GET /health inside the container).
start() {
  printf 'APP_IMAGE=%s\n' "$1" > .env
  docker compose up -d --no-build --wait --wait-timeout "$WAIT_SECONDS"
}

current() { cat .deployed-image 2> /dev/null || true; }

if [ "${1:-}" = "--rollback" ]; then
  previous=$(cat .previous-image 2> /dev/null || true)
  [ -n "$previous" ] || fail "되돌릴 이전 이미지 기록(.previous-image) 없음"
  log "이전 이미지로 되돌림: ${previous##*:}"
  start "$previous" || fail "이전 이미지도 healthy가 되지 않음: docker compose logs --tail 50 backend"
  current > .previous-image
  printf '%s\n' "$previous" > .deployed-image
  log "되돌리기 완료"
  exit 0
fi

registry_user=""
if [ "${1:-}" = "--login" ]; then
  registry_user="${2:?--login 뒤에 사용자 이름}"
  shift 2
fi
image="${1:?배포할 이미지 (예: ghcr.io/<owner>/5dots-backend:<sha>)}"

if [ -n "$registry_user" ]; then
  # The token is read from stdin and passed on through a pipe only.
  IFS= read -r token || fail "stdin에 토큰 없음"
  printf '%s\n' "$token" | docker login ghcr.io -u "$registry_user" --password-stdin > /dev/null
  unset token
  trap 'docker logout ghcr.io > /dev/null 2>&1 || true' EXIT
fi

log "이미지 받기: ${image##*:}"
docker pull --quiet "$image" > /dev/null || fail "이미지를 받지 못함: 서비스는 바뀌지 않음"

before=$(current)
log "새 이미지로 시작하고 healthy까지 기다림 (최대 ${WAIT_SECONDS}초)"
if ! start "$image"; then
  docker compose logs --tail 30 backend || true
  if [ -n "$before" ]; then
    log "직전 이미지로 되돌림: ${before##*:}"
    start "$before" || fail "직전 이미지도 healthy가 되지 않음"
    fail "새 이미지가 healthy가 되지 않아 직전 이미지로 되돌렸음"
  fi
  fail "새 이미지가 healthy가 되지 않음 (되돌릴 직전 이미지 기록 없음)"
fi

if [ -n "$before" ] && [ "$before" != "$image" ]; then
  printf '%s\n' "$before" > .previous-image
fi
printf '%s\n' "$image" > .deployed-image

# Keep only the running image and the previous one (--rollback then needs no new login).
repo="${image%:*}"
previous=$(cat .previous-image 2> /dev/null || true)
docker image ls "$repo" --format '{{.Repository}}:{{.Tag}}' | while read -r ref; do
  if [ "$ref" != "$image" ] && [ "$ref" != "$previous" ]; then
    docker image rm "$ref" > /dev/null 2>&1 || true
  fi
done
docker image prune -f > /dev/null 2>&1 || true
log "배포 완료"
