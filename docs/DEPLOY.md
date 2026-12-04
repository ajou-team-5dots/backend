# 배포

지금은 **내부 테스트**용이다. HTTP로 띄우고, VM 보안 그룹은 팀원 IP만 3000 포트에 연다. HTTPS(Caddy)와 자동 배포는 이번 범위가 아니며 나중에 붙인다.

## 1. VM 준비 (처음 한 번)

- VM: Ubuntu 24.04 arm64, `t4g.small`, ClickHouse DB와 **같은 VPC**에 둔다
- 보안 그룹: 3000 포트는 팀원 IP만 연다(Vercel → 백엔드 3000 포트는 Tailscale을 거치지 않는다). 22(SSH) 포트는 현재 열려 있으며 Tailscale SSH 확인 뒤 닫을 예정(결정 대기)이다. DB 보안 그룹의 8123 포트는 이 VM의 보안 그룹에서만 받는다([ENV.md](./ENV.md#4-운영-ec2) 4절 참고)
- Docker Engine과 compose 플러그인을 설치한다(Docker 공식 apt 저장소)

```bash
sudo apt-get update
sudo apt-get install -y ca-certificates curl
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "${UBUNTU_CODENAME:-$VERSION_CODENAME}") stable" | sudo tee /etc/apt/sources.list.d/docker.list > /dev/null
sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo usermod -aG docker "$USER"   # 다시 로그인해야 적용
docker compose version
```

- 주의: `t4g.small`은 메모리 2GB다. 서버에서 이미지를 빌드하다 메모리가 모자라 멈추면 스왑을 1~2GB 잡는다
- Tailscale 설치·연결(백엔드 VM·DB VM). 실행 뒤 나오는 주소로 브라우저에서 로그인을 승인한다. Tailscale SSH를 쓰므로 pem 키(`-i <SSH 키>`)가 필요 없고, 내 컴퓨터도 같은 Tailscale 네트워크(tailnet)에 로그인해 있어야 한다

```bash
curl -fsSL https://tailscale.com/install.sh | sh
sudo tailscale up --ssh
```

- `CLICKHOUSE_URL`은 그대로 DB의 **VPC 사설 IP**를 쓴다(Tailscale 주소 아님)
- 접속이 안 되면 내 컴퓨터에서 `tailscale status`로 두 VM(`<백엔드 Tailscale 이름>`, `<DB Tailscale 이름>`)이 보이는지 확인한다

## 2. `/opt/backend/.env` 만들기 (처음 한 번)

```bash
sudo mkdir -p /opt/backend
sudo chown "$USER":"$USER" /opt/backend
touch /opt/backend/.env && chmod 600 /opt/backend/.env
sudo chown "$USER":"$USER" /opt/backend/.env   # compose를 실행하는 사용자 소유로 (600 유지)
nano /opt/backend/.env   # 키를 적는다
```

- 첫 배포 전이라 소스가 아직 없다. 키 이름은 repo의 `.env.example`을 보고 적는다
- 키 목록과 설명은 `.env.example`과 [ENV.md](./ENV.md#1-키-목록) 1절을 참고한다
- **`.env`에 `NODE_ENV`·`PORT`·`PRECOMPUTED_DIR`을 넣지 않는다.** `compose.yaml`이 `production`·`3000`·`/app/data/precomputed`로 고정하고, `.env`에 있어도 무시된다. `CLICKHOUSE_URL`은 DB의 **사설 IP** 주소를 적는다
- **`API_KEYS`는 production에서 필수다.** 비우면 컨테이너가 **재시작을 반복하고**(`docker compose ps`의 STATUS가 `Restarting`), 로그에 `환경 변수 설정 오류: API_KEYS(없음)`가 나온다
- 키 만들기는 `openssl rand -hex 32`를 쓴다. production에서는 이 명령이 만드는 **64자 소문자 hex만** 통과한다(손으로 친 값·저장소의 테스트 키는 시작 시 거부). 만든 키는 팀 비밀번호 관리자에 두고, 같은 값을 Vercel `API_KEYS` 자리([ENV.md](./ENV.md#5-vercel-front-demo) 5절)에도 넣는다. 교체 순서는 [ENV.md](./ENV.md#1-키-목록) 1절을 참고한다
- **`REVALIDATE_TOKEN`도 production에서 필수다.** 비우면 컨테이너가 **재시작을 반복하고**(`docker compose ps`의 STATUS가 `Restarting`), 로그에 `환경 변수 설정 오류: REVALIDATE_TOKEN(없음)`가 나온다. `openssl rand -hex 32`로 만든 같은 64자 소문자 hex만 통과하며, **API 키와 같아도 재시작을 반복한다.** 팀 비밀번호 관리자에 둔다(Vercel에는 넣지 않는다)
- 이미 배포한 VM은 다음 배포 전에 `/opt/backend/.env`에 `REVALIDATE_TOKEN`을 더하고, `PRECOMPUTED_DIR`·`NODE_ENV`·`PORT` 줄은 지운다
- `.env` 값은 적힌 그대로 쓰인다(`$`가 들어 있어도 변수로 풀리지 않는다). 따옴표로 감싸지 않는다
- 값은 **팀 비밀번호 관리자**에서 받는다. 메신저·Notion·GitHub(Secrets 포함)에 두지 않는다
- 파일 주인은 `docker compose`를 실행하는 사용자다. `docker compose`는 `env_file`을 실행한 사용자 권한으로 읽으므로, root 소유 600이면 `open /opt/backend/.env: permission denied`로 실패한다. 위 `chown`으로 소유자만 바꾸고 권한은 600을 유지한다
- Ghostty 같은 터미널에서 접속해 `nano`가 `Error opening terminal`로 열리지 않으면 `TERM=xterm-256color nano /opt/backend/.env`로 연다(root 소유 파일이면 `sudo TERM=xterm-256color nano /opt/backend/.env`)
- 배포는 이 파일을 건드리지 않는다. 값을 바꾸면 파일을 고치고 `/opt/backend/app`에서 `docker compose up -d`로 다시 띄운다(`restart`는 `env_file` 변경을 반영하지 않는다)

## 3. 배포

로컬(내 컴퓨터)에서 배포할 커밋을 묶어 보내고 VM에 접속한다. `git archive`는 커밋된 파일만 담으므로 `.env`는 들어가지 않는다. Tailscale SSH를 쓰므로 `-i <SSH 키>`는 필요 없다.

```bash
git archive --format=tar.gz -o backend.tar.gz <브랜치 또는 커밋>
scp backend.tar.gz ubuntu@<백엔드 Tailscale 이름>:/opt/backend/
ssh ubuntu@<백엔드 Tailscale 이름>
```

VM에서 이미지를 빌드하고 컨테이너를 띄운다.

```bash
cd /opt/backend
rm -rf app.new && mkdir app.new && tar -xzf backend.tar.gz -C app.new
docker image tag 5dots-backend:latest 5dots-backend:prev 2>/dev/null || true   # 되돌리기용 이미지
# 아래 네 줄은 &&로 이어져 있어, 빌드가 실패하면 교체와 재시작을 하지 않는다(지금 도는 컨테이너와 app은 그대로)
(cd app.new && docker compose build) \
  && { rm -rf app.prev && { [ -d app ] && mv app app.prev || true; }; } \
  && mv app.new app \
  && cd app && docker compose up -d
docker image prune -f                              # 태그 없는 옛 이미지 정리 (prev는 남는다)
docker builder prune -f --filter until=168h        # 7일 넘은 빌드 캐시 정리
```

- 새 소스는 `app.new`에 풀고 **빌드가 성공한 뒤에만** `app`과 바꾼다. 빌드가 실패하면 서비스와 `app`은 그대로다
- 소스는 `/opt/backend/app`, 비밀 값은 `/opt/backend/.env`다. 둘을 나눠 두어 배포가 `.env`를 지우지 않는다
- 직전 배포의 소스는 `/opt/backend/app.prev`, 이미지는 `5dots-backend:prev`로 하나씩 남는다
- compose 프로젝트 이름은 `5dots-backend`로 고정돼 있어 `app`과 `app.prev` 어느 폴더에서 실행해도 같은 컨테이너를 다룬다
- 프로젝트 이름을 고정하기 전 버전으로 이미 띄운 VM은, 이 버전을 처음 배포하기 전에 한 번만 `cd /opt/backend/app && docker compose -p app down`으로 옛 컨테이너를 내린다(안 하면 3000 포트가 겹친다)
- 컨테이너는 읽기 전용 파일 시스템(`/tmp`만 쓰기 가능), 모든 Linux capability 제거, `no-new-privileges`로 돈다
- 컨테이너는 `restart: unless-stopped`라 VM이 재부팅돼도 다시 뜬다
- 로그는 `json-file`로 10MB씩 3개까지만 남는다
- 마지막 두 정리 명령은 `t4g.small` 디스크가 빌드마다 차지 않도록 옛 이미지와 빌드 캐시를 비운다

## 4. 확인

`/health`만 키 없이 열리고, `/health/db`와 `/encounters/...`는 `x-api-key` 헤더가 필요하다. 키를 셸 기록에 남기지 않도록 먼저 입력받는다.

```bash
read -rs API_KEY   # 키를 붙여 넣고 Enter (화면과 셸 기록에 남지 않는다)
docker compose ps                     # STATUS가 healthy인지 (healthcheck는 30초마다 /health)
curl -s localhost:3000/health         # {"status":"ok"} (키 필요 없음)
curl -s -o /dev/null -w '%{http_code}\n' localhost:3000/health/db                                            # 401 (키 없음)
printf 'x-api-key: %s\n' "$API_KEY" | curl -s -o /dev/null -w '%{http_code}\n' -H @- localhost:3000/health/db   # 200. 503이면 DB 연결 실패
printf 'x-api-key: %s\n' "$API_KEY" | curl -s -H @- 'localhost:3000/encounters/count?monster=small_zombie&heavy=include&period=current'
# {"monster":"small_zombie","encounters":4429,"known":true}
printf 'x-api-key: %s\n' "$API_KEY" | curl -s -H @- 'localhost:3000/encounters/count?monster=nobody'
# {"monster":"nobody","encounters":0,"known":false}
docker compose logs --tail 100 backend
unset API_KEY
```

- `docker compose ps`의 STATUS가 `Restarting`이면 `docker compose logs --tail 50 backend`로 원인(`환경 변수 설정 오류: ...` 등)을 본다
- `curl -H "x-api-key: $API_KEY"`처럼 쓰면 키가 `ps`에 잠깐 보이므로 `printf ... | curl -H @-`로 넘긴다
- 팀원 PC에서는 `http://<VM 주소>:3000/health`(키 없이)로 확인한다. 다른 경로를 브라우저 주소창으로 열면 401이 정상이다
- 401이면 볼 것: 헤더 이름(`x-api-key`), `.env`의 `API_KEYS`와 같은 값인지, 앞뒤 공백
- `/health/db`가 503이면 볼 것: `.env`의 `CLICKHOUSE_URL`(사설 IP인지), DB 보안 그룹이 이 VM 보안 그룹을 허용하는지, 계정·비밀번호
- 환경 변수가 없거나 틀리면 컨테이너가 바로 멈추고 로그에 **키 이름만** 나온다(`환경 변수 설정 오류: ...`)

## 5. ClickHouse 적재 뒤 캐시 비우기

ClickHouse 적재 뒤에는 캐시를 비워야 새 데이터와 새 몬스터 목록이 보인다(안 하면 `CACHE_TTL_MS`, 기본 1시간 뒤). **미리 계산 JSON(Python 배치 결과)은 이미지에 들어 있으므로** `data/precomputed`에 커밋한 뒤 3절로 다시 빌드·배포해야 반영된다(새 컨테이너라 캐시도 비어 있다).

```bash
read -rs REVALIDATE_TOKEN   # 토큰을 붙여 넣고 Enter
printf 'x-revalidate-token: %s\n' "$REVALIDATE_TOKEN" | curl -s -X POST -H @- localhost:3000/admin/cache/clear   # {"cleared":<비운 항목 수>}
unset REVALIDATE_TOKEN
```

- 토큰이 없거나 틀리면 401. API 키로는 비울 수 없다. 자세한 것은 [ENV.md](./ENV.md#1-키-목록) 1절

## 6. 되돌리기

직전 이미지와 그 소스로 돌아가고, `app`이 다시 지금 도는 소스를 가리킨다.

```bash
docker image tag 5dots-backend:prev 5dots-backend:latest
cd /opt/backend
rm -rf app.bad && mv app app.bad && mv app.prev app    # 문제 있는 소스는 app.bad로 비켜 둔다
cd app && docker compose up -d --no-build
```

- 원인을 확인한 뒤 `app.bad`는 지운다. 두 단계 이상 되돌리려면 그 커밋으로 3절을 다시 한다

## 7. 나중에 바꿀 것

- 보안 그룹의 22(SSH) 포트는 Tailscale SSH 확인 뒤 닫는다(결정 대기)
- Caddy(HTTPS)를 앞에 두면 `compose.yaml`의 `ports`를 `127.0.0.1:3000:3000`으로 바꾸고 보안 그룹의 3000을 닫는다
- 자동 배포(GitHub Actions)는 별도 이슈
