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
# No `set -x`: Actions logs are public for this public repo. For the same reason container logs
# (private addresses, DB error text) never go to stdout: they are saved under LOG_DIR on the VM
# and only the file path is printed.
set -euo pipefail

DIR=/opt/backend/compose
ENV_FILE=/opt/backend/.env
LOG_DIR=/opt/backend/logs
WAIT_SECONDS=120
# The only image CI builds (deploy.yml IMAGE), tagged with the full commit SHA. The owner is fixed
# here rather than taken from the argument, so no other account's image can be started through
# this script. Checked before the value reaches compose/.env or docker. If the repo moves to
# another owner, change both lines.
IMAGE_REPO=ghcr.io/ajou-team-5dots/5dots-backend
IMAGE_RE='^ghcr\.io/ajou-team-5dots/5dots-backend:[0-9a-f]{40}$'
# A GitHub login (github.actor), optionally a bot account.
USER_RE='^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\[bot\])?$'

log() { printf '[deploy] %s\n' "$*"; }
fail() {
  log "실패: $*"
  exit 1
}

cd "$DIR"
# One deploy at a time on this VM (Actions concurrency does not cover a manual run).
exec 9> "$DIR/.deploy.lock"
flock -n 9 || fail "다른 배포가 진행 중"
[ -f "$ENV_FILE" ] || fail "$ENV_FILE 없음 (DEPLOY.md 2절)"
# Secrets: only the user running compose may read them (DEPLOY.md 2절). Any mode without group or
# other bits passes (600, or the stricter 400). The owner must be this user: compose reads env_file
# with the caller's rights, so a root-owned 600 file would pass here and fail later in compose.
# The owner is compared by uid and never printed (Actions logs are public).
read -r env_mode env_uid <<< "$(stat -c '%a %u' "$ENV_FILE")"
[ "$env_uid" = "$(id -u)" ] ||
  fail "$ENV_FILE 소유자가 배포를 실행하는 사용자가 아님: sudo chown \"\$USER\" $ENV_FILE"
(((8#$env_mode & 8#077) == 0)) ||
  fail "$ENV_FILE 에 그룹·기타 권한이 있음(지금 $env_mode): chmod 600 $ENV_FILE"
[ -r "$ENV_FILE" ] || fail "$ENV_FILE 을 읽을 수 없음(지금 $env_mode): chmod 600 $ENV_FILE"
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

valid_image() { [[ "$1" =~ $IMAGE_RE ]]; }

# Records `$1` (the image that was running) as the one --rollback goes back to. A record that
# fails IMAGE_RE (an older format, a hand edit) is not carried over: the stale .previous-image is
# removed so --rollback reports "no record" instead of going back two deploys. Empty `$1` (no
# .deployed-image) also leaves no record.
remember_previous() {
  if [ -z "$1" ]; then
    rm -f .previous-image
  elif valid_image "$1"; then
    printf '%s\n' "$1" > .previous-image
  else
    rm -f .previous-image
    log ".deployed-image 형식이 이미지 규칙과 달라 직전 이미지로 기록하지 않음(--rollback 불가)"
  fi
}

# Saves the last container logs to a file only the VM user can read and prints its path.
# Never fatal: it runs right before a rollback, and under `set -e` a failed save (log folder not
# writable, disk full) would otherwise end the script and skip that rollback.
save_logs() {
  local file
  file="$LOG_DIR/deploy-$(date -u +%Y%m%dT%H%M%SZ).log"
  if (umask 077 && mkdir -p "$LOG_DIR" &&
    docker compose logs --no-color --tail 100 backend > "$file" 2>&1) 2> /dev/null; then
    log "컨테이너 로그를 VM에 저장함: $file"
  else
    log "컨테이너 로그 저장 실패($LOG_DIR): VM에서 docker compose logs --tail 100 backend로 본다"
  fi
}

if [ "${1:-}" = "--rollback" ]; then
  previous=$(cat .previous-image 2> /dev/null || true)
  [ -n "$previous" ] || fail "되돌릴 이전 이미지 기록(.previous-image) 없음"
  valid_image "$previous" || fail ".previous-image 형식이 이미지 규칙과 다름"
  log "이전 이미지로 되돌림: ${previous##*:}"
  if ! start "$previous"; then
    save_logs
    fail "이전 이미지도 healthy가 되지 않음"
  fi
  remember_previous "$(current)"
  printf '%s\n' "$previous" > .deployed-image
  log "되돌리기 완료"
  exit 0
fi

registry_user=""
if [ "${1:-}" = "--login" ]; then
  registry_user="${2:?--login 뒤에 사용자 이름}"
  [[ "$registry_user" =~ $USER_RE ]] || fail "--login 사용자 이름 형식 오류"
  shift 2
fi
image="${1:?배포할 이미지 (예: ${IMAGE_REPO}:<커밋 SHA 40자>)}"
# The value itself is not echoed: it came from outside this script.
valid_image "$image" || fail "이미지 형식 오류: ${IMAGE_REPO}:<커밋 SHA 40자>만 받음"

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
  save_logs
  [ -n "$before" ] || fail "새 이미지가 healthy가 되지 않음 (되돌릴 직전 이미지 기록 없음)"
  # The record exists but is not an image this script accepts: say so rather than "no record".
  valid_image "$before" ||
    fail "새 이미지가 healthy가 되지 않음 (.deployed-image 형식이 이미지 규칙과 달라 되돌리지 않음)"
  log "직전 이미지로 되돌림: ${before##*:}"
  start "$before" || fail "직전 이미지도 healthy가 되지 않음"
  fail "새 이미지가 healthy가 되지 않아 직전 이미지로 되돌렸음"
fi

# Empty $before (no .deployed-image) also clears an old .previous-image: it would not be the
# image this deploy replaced.
if [ "$before" != "$image" ]; then
  remember_previous "$before"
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
