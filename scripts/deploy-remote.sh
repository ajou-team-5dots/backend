#!/usr/bin/env bash
# Runs ON the backend VM. Same steps as docs/DEPLOY.md sections 3 and 6, used by
# .github/workflows/deploy.yml and by hand:
#
#   bash deploy-remote.sh [archive]     deploy (default archive: /opt/backend/backend.tar.gz)
#   bash deploy-remote.sh --rollback    go back to the previous image and source
#
# Deploy: unpack into app.new, build, and only after a successful build swap app.new in and
# restart. If /health does not answer afterwards, roll back to the previous app and exit 1.
# /opt/backend/.env is never touched. No `set -x`: the log is public for a public repo's Actions.
set -euo pipefail

BASE=/opt/backend
IMAGE=5dots-backend
HEALTH_URL=http://127.0.0.1:3000/health
HEALTH_TRIES=45 # x 2 s

log() { printf '[deploy] %s\n' "$*"; }
fail() {
  log "실패: $*"
  exit 1
}

cd "$BASE"
# One deploy at a time on this VM (Actions concurrency does not cover a manual run).
exec 9> "$BASE/.deploy.lock"
flock -n 9 || fail "다른 배포가 진행 중"
[ -f "$BASE/.env" ] || fail "/opt/backend/.env 없음 (DEPLOY.md 2절)"

healthy() {
  local i
  for ((i = 0; i < HEALTH_TRIES; i++)); do
    if curl -fsS -o /dev/null --max-time 3 "$HEALTH_URL"; then
      return 0
    fi
    sleep 2
  done
  return 1
}

rollback() {
  [ -d app.prev ] || fail "되돌릴 app.prev 없음"
  docker image inspect "$IMAGE:prev" > /dev/null 2>&1 || fail "되돌릴 이미지 $IMAGE:prev 없음"
  log "직전 이미지와 소스로 되돌림"
  docker image tag "$IMAGE:prev" "$IMAGE:latest"
  rm -rf app.bad
  if [ -d app ]; then
    mv app app.bad # the failed source, kept for a look
  fi
  mv app.prev app
  (cd app && docker compose up -d --no-build)
  healthy || fail "되돌린 뒤에도 /health 응답 없음: docker compose logs --tail 50 backend"
  log "되돌리기 완료 (문제 있던 소스는 app.bad)"
}

if [ "${1:-}" = "--rollback" ]; then
  rollback
  exit 0
fi

ARCHIVE="${1:-$BASE/backend.tar.gz}"
[ -f "$ARCHIVE" ] || fail "묶음 파일 없음: $(basename "$ARCHIVE")"

log "app.new에 풀기"
rm -rf app.new
mkdir app.new
tar -xzf "$ARCHIVE" -C app.new

# Keep the image now running as :prev for a rollback (none on the very first deploy).
docker image tag "$IMAGE:latest" "$IMAGE:prev" 2> /dev/null || true

log "이미지 빌드 (실패하면 지금 도는 컨테이너와 app은 그대로)"
(cd app.new && docker compose build) || fail "빌드 실패: 서비스는 바뀌지 않음"

log "소스 교체와 재시작"
rm -rf app.prev
if [ -d app ]; then
  mv app app.prev
fi
mv app.new app

log "/health 확인"
if ! (cd app && docker compose up -d) || ! healthy; then
  log "/health 응답 없음: 직전 배포로 되돌림"
  (cd app && docker compose logs --tail 30 backend) || true
  rollback
  fail "새 버전이 뜨지 않아 직전 버전으로 되돌렸음"
fi

docker image prune -f > /dev/null                       # untagged old images (:prev stays)
docker builder prune -f --filter until=168h > /dev/null # build cache older than 7 days
log "배포 완료"
