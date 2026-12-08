# 배포

백엔드 VM 앞단은 nginx(80/443)와 certbot으로 HTTPS를 붙이고, 앱은 `127.0.0.1:3000`에만 열어 외부에서 3000 포트로는 닿지 않는다. Vercel(Next 서버)은 `https://<API 도메인>`으로 호출한다.

## 1. VM 준비 (처음 한 번)

- VM: Ubuntu 24.04 arm64, `t4g.small`, ClickHouse DB와 **같은 VPC**에 둔다
- 보안 그룹: 80·443 포트를 연다(certbot 발급·갱신에 80 포트가 필요하다). 3000 포트는 닫는다. 22(SSH) 포트는 현재 열려 있으며 Tailscale 접속 확인 뒤 닫을 예정(결정 대기)이다. DB 보안 그룹의 8123 포트는 이 VM의 보안 그룹에서만 받는다([ENV.md](./ENV.md#4-운영-ec2) 4절 참고)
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

- 메모리: `t4g.small`은 메모리 2GB지만 VM에서 이미지를 빌드하지 않고 pull만 하므로 스왑은 보통 필요 없다
- Tailscale 설치·연결(백엔드 VM·DB VM). 실행 뒤 나오는 주소로 브라우저에서 로그인을 승인한다. 내 컴퓨터도 같은 Tailscale 네트워크(tailnet)에 로그인해 있어야 한다

```bash
# 백엔드 VM: Tailscale을 사설 경로로만 쓰고 SSH는 일반 키 접속
curl -fsSL https://tailscale.com/install.sh | sh
sudo tailscale up
sudo tailscale set --ssh=false

# DB VM: Tailscale SSH 유지
curl -fsSL https://tailscale.com/install.sh | sh
sudo tailscale up --ssh
```

- 백엔드 VM은 Tailscale SSH를 꺼 둔다(켜면 Tailscale IP의 22번을 `tailscaled`가 가로채 SSH 키가 쓰이지 않는다). 사람·CI 모두 `ssh -i <SSH 키> ubuntu@<백엔드 Tailscale IP>`처럼 일반 SSH 키로 접속한다
- DB VM은 Tailscale SSH를 유지해 키 없이 `ssh <사용자>@<DB Tailscale 이름>`으로 접속한다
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
- 키 만들기는 `openssl rand -hex 32`를 쓴다. production에서는 이 명령이 만드는 **64자 소문자 hex만** 통과한다(손으로 친 값·저장소의 테스트 키는 시작 시 거부). 만든 키는 팀 비밀번호 관리자에 두고, 같은 값을 Vercel `API_KEYS` 자리([ENV.md](./ENV.md#5-vercel-frontend) 5절)에도 넣는다. 교체 순서는 [ENV.md](./ENV.md#1-키-목록) 1절을 참고한다
- **`REVALIDATE_TOKEN`도 production에서 필수다.** 비우면 컨테이너가 **재시작을 반복하고**(`docker compose ps`의 STATUS가 `Restarting`), 로그에 `환경 변수 설정 오류: REVALIDATE_TOKEN(없음)`가 나온다. `openssl rand -hex 32`로 만든 같은 64자 소문자 hex만 통과하며, **API 키와 같아도 재시작을 반복한다.** 팀 비밀번호 관리자에 둔다(Vercel에는 넣지 않는다)
- 이미 배포한 VM은 다음 배포 전에 `/opt/backend/.env`에 `REVALIDATE_TOKEN`을 더하고, `PRECOMPUTED_DIR`·`NODE_ENV`·`PORT` 줄은 지운다
- `.env` 값은 적힌 그대로 쓰인다(`$`가 들어 있어도 변수로 풀리지 않는다). 따옴표로 감싸지 않는다
- 값은 **팀 비밀번호 관리자**에서 받는다. 메신저·Notion·GitHub(Secrets 포함)에 두지 않는다
- 파일 주인은 `docker compose`를 실행하는 사용자다. `docker compose`는 `env_file`을 실행한 사용자 권한으로 읽으므로, root 소유 600이면 `open /opt/backend/.env: permission denied`로 실패한다. 위 `chown`으로 소유자만 바꾸고 권한은 600을 유지한다
- Ghostty 같은 터미널에서 접속해 `nano`가 `Error opening terminal`로 열리지 않으면 `TERM=xterm-256color nano /opt/backend/.env`로 연다(root 소유 파일이면 `sudo TERM=xterm-256color nano /opt/backend/.env`)
- 배포는 이 파일을 건드리지 않는다. 값을 바꾸면 파일을 고치고 `/opt/backend/compose`에서 `docker compose up -d --no-build`로 다시 띄운다(`restart`는 `env_file` 변경을 반영하지 않는다)

## 3. HTTPS (nginx·certbot) (처음 한 번)

앱 컨테이너는 `127.0.0.1:3000`에만 열리고(로컬 개발은 그대로 `http://localhost:3000`), 외부 요청은 VM의 nginx가 80·443 포트로 받아 프록시한다.

```bash
sudo apt-get install -y nginx certbot python3-certbot-nginx
```

`/etc/nginx/sites-available/<이름>`을 만들고 `/etc/nginx/sites-enabled/`로 심볼릭 링크를 건 뒤 반영한다.

```nginx
server {
    server_name <API 도메인>;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

```bash
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d <API 도메인>   # 80→443 리디렉션 선택
```

- DNS A 레코드가 VM 공인 IP(Elastic IP)를 가리켜야 하고, 보안 그룹 80 포트가 열려 있어야 인증서 발급과 갱신이 된다
- 갱신은 certbot 패키지의 `certbot.timer`가 자동으로 한다. 확인은 `systemctl list-timers certbot.timer`, 시험은 `sudo certbot renew --dry-run`
- 확인: `curl -s https://<API 도메인>/health` → `{"status":"ok"}`

## 4. 수동 배포

이미지는 CI만 빌드해 GHCR(`ghcr.io/<owner>/5dots-backend`)에 올린다. VM에서는 빌드하지 않고 pull만 한다. 보통은 GitHub Actions 화면에서 `Run workflow`(브랜치 선택)로 배포한다. 로컬(내 컴퓨터)에서 개발할 때는 그대로 `docker compose up --build`를 쓴다(`APP_IMAGE`가 없으면 로컬 `5dots-backend:latest`를 사용한다).

VM에서 직접 특정 커밋 이미지를 배포하려면 `/opt/backend/compose`에서 `deploy-remote.sh`를 실행한다(VM이 GHCR에 로그인돼 있어야 한다: `read:packages` 권한 토큰으로 `docker login ghcr.io` 한 번).

```bash
cd /opt/backend/compose
bash deploy-remote.sh ghcr.io/<owner>/5dots-backend:<커밋 SHA>
```

### VM 폴더 구조

| 경로                                         | 역할                                   | 관리 주체                  |
| -------------------------------------------- | -------------------------------------- | -------------------------- |
| `/opt/backend/.env`                          | 비밀 값(`CLICKHOUSE_*`, `API_KEYS` 등) | 사람(배포가 건드리지 않음) |
| `/opt/backend/compose/compose.yaml`          | compose 설정                           | 배포마다 복사              |
| `/opt/backend/compose/compose.override.yaml` | VM 전용 추가 설정(선택, 마운트 등)     | 사람(배포가 건드리지 않음) |
| `/opt/backend/compose/.env`                  | `APP_IMAGE=<이미지>:<SHA>` 한 줄만     | 배포 스크립트가 기록       |
| `/opt/backend/compose/.deployed-image`       | 지금 실행 중인 이미지 기록             | 배포 스크립트가 기록       |
| `/opt/backend/compose/.previous-image`       | 직전 이미지 기록                       | 배포 스크립트가 기록       |
| `/opt/backend/compose/.deploy.lock`          | 동시 배포 방지 잠금                    | 배포 스크립트가 사용       |

### VM 전용 override (선택)

override 파일(`compose.override.yaml`)은 **실행하는 `compose.yaml`과 같은 폴더**에 둔다. `docker compose`가 `-f` 없이 실행될 때 같은 폴더의 override를 자동으로 합치기 때문이다. 자동·스크립트 배포는 `/opt/backend/compose/compose.override.yaml`, 옛 수동 방식(`/opt/backend/app`)으로 띄울 때는 `/opt/backend/app/compose.override.yaml`을 쓴다. 배포는 `compose.yaml`만 복사하고 override 파일은 덮거나 지우지 않으며, 파일이 있으면 `[deploy] compose.override.yaml 함께 적용` 로그를 남긴다.

```yaml
services:
  backend:
    volumes:
      - /opt/backend/<데이터 폴더>:/<컨테이너 경로>:ro
    environment:
      <키>: <값>
```

- 비밀 값은 override가 아니라 `/opt/backend/.env`에 둔다

### `deploy-remote.sh`가 하는 일

`bash deploy-remote.sh [--login <user>] <image>` 순서:

1. `/opt/backend/compose/.deploy.lock`으로 VM 내 동시 배포를 막고, `/opt/backend/.env`가 없으면 중단한다(`.env`는 건드리지 않는다)
2. `--login`이 있으면 표준 입력으로 받은 토큰으로 `ghcr.io`에 로그인하고(종료 시 자동 로그아웃), 이미지를 `docker pull`한다(실패하면 서비스는 그대로 두고 끝난다)
3. `compose/.env`에 `APP_IMAGE`를 쓰고 `docker compose up -d --no-build --wait`로 컨테이너를 띄운다(compose healthcheck = 컨테이너 안 `/health`, 시작 중 2초마다 확인, 최대 120초)
   - `/health`는 서버가 ClickHouse의 `mart.daily_*` 9개와 `mart.meta_*` 6개를 메모리에 다 읽은 뒤에만 200이고, 그 전에는 `503`(`Retry-After: 10`)이다. 그래서 읽기가 120초 안에 끝나야 배포가 통과한다(읽는 시간은 `pnpm test:db`가 출력하는 `읽기 …ms`로 확인. 운영 VM 기준 시간은 `확인 필요`). 첫 읽기 전에는 실패해도 10초마다 다시 읽는다. 이미 읽은 데이터로 응답하는 중에 새 버전 읽기가 실패하면, 그 같은 버전은 10초·20초·40초…처럼 간격을 두 배씩 늘려(최대 30분) 다시 읽는다(`data_version` 확인은 1분마다 그대로, 새 버전이 나오면 바로 읽는다)
   - EC2에 `mart.meta_*` 뷰 6개와 `mart.data_version`의 `DEPENDS ON`이 없으면 읽기가 계속 실패해 healthy가 되지 않는다
4. healthy가 되지 않으면 최근 로그 30줄을 보여 주고 **직전 이미지로 자동 되돌린 뒤** 실패로 끝난다(첫 배포처럼 `.deployed-image`가 없으면 되돌리지 못하고 실패로만 끝난다)
5. 성공하면 `.previous-image`·`.deployed-image`를 갱신하고, 지금·직전 이미지를 제외한 옛 이미지를 삭제한다

- compose 프로젝트 이름은 `5dots-backend`로 고정돼 있다
- 컨테이너는 읽기 전용 파일 시스템(`/tmp`만 쓰기 가능), 모든 Linux capability 제거, `no-new-privileges`로 돈다
- 컨테이너는 `restart: unless-stopped`라 VM이 재부팅돼도 다시 뜬다
- 로그는 `json-file`로 10MB씩 3개까지만 남는다

## 5. 자동 배포 (GitHub Actions)

`.github/workflows/deploy.yml`이 검증·이미지 빌드·GHCR push·VM pull을 순서대로 실행한다.

- **실행 조건**: `main`에 push되거나 Actions 화면에서 직접 실행(`workflow_dispatch`, 브랜치 선택 가능)할 때만 돈다. `pull_request`에서는 돌지 않아 fork PR이 이미지를 push하거나 VM에 닿을 수 없다
- **동시성·고정**: 동시 실행 그룹(`deploy-prod`)으로 한 번에 하나만 돌린다(진행 중인 배포를 취소하지 않고 다음 실행이 기다린다). 모든 GitHub Action은 커밋 SHA로 고정돼 있다
- **3단계 job**:
  1. **verify**: `pnpm check`와 `pnpm build`
  2. **build**: GitHub arm64 러너(`ubuntu-24.04-arm`)에서 이미지를 빌드해 `ghcr.io/<owner>/5dots-backend`에 `<커밋 SHA>`와 `latest` 태그로 push
  3. **deploy**(`environment: production`): 러너가 Tailscale 임시 노드(`tag:ci`)로 tailnet에 들어가 VM의 **Tailscale IP로 일반 SSH 키 접속** → `compose.yaml`과 `scripts/deploy-remote.sh`를 `/opt/backend/compose/`로 `scp` → `deploy-remote.sh --login` 실행 → VM 안에서 `curl localhost:3000/health` 확인(공개 도메인을 저장소에 쓰지 않기 위해 VM 안에서 확인한다)
- **GHCR pull 토큰**: `deploy` job의 `GITHUB_TOKEN`(`packages: read`, job 동안만 유효)을 **ssh 표준 입력으로만** 넘긴다(명령줄로 넘기면 VM의 `ps`에 보인다). VM은 pull 뒤 바로 로그아웃한다

### 준비물 체크리스트 (처음 한 번)

- [ ] 배포 전용 SSH 키 만들기(내 컴퓨터): `ssh-keygen -t ed25519 -N '' -C 5dots-backend-deploy -f ./deploy_key` → `deploy_key.pub`를 VM `~ubuntu/.ssh/authorized_keys`에 추가(`ssh -i <내 SSH 키> ubuntu@<백엔드 Tailscale IP> 'cat >> ~/.ssh/authorized_keys' < deploy_key.pub`) → 개인 키(`deploy_key`)는 아래 GitHub secret에 넣은 뒤 내 컴퓨터에서 지운다(팀원 개인 키를 재사용하지 않는다)
- [ ] VM에 폴더 만들기: `mkdir -p /opt/backend/compose`(`ubuntu` 소유)
- [ ] Tailscale: tailnet 정책이 `tag:ci` → 백엔드 VM 22번을 허용하는지 확인(지금은 전체 허용)하고, 백엔드 VM의 Tailscale SSH는 꺼 둔다(1절). OAuth client(Auth Keys 쓰기 권한, 태그 `tag:ci`)는 다른 프로젝트와 같은 것을 써도 된다
- [ ] GitHub 저장소에 `production` environment 만들기(승인자·허용 브랜치는 선택) 후 secrets 5개 등록: `TS_OAUTH_CLIENT_ID`, `TS_OAUTH_SECRET`, `SSH_PRIVATE_KEY`(위 개인 키 전체), `SSH_HOST`(백엔드 **Tailscale IP**), `SSH_USER`(`ubuntu`). 앞 방식의 `DEPLOY_HOST`는 더 이상 쓰지 않는다
- [ ] GHCR 패키지 `5dots-backend`: 첫 빌드 때 생긴다. 패키지 설정에서 비공개(private)로 둔다
- [ ] VM의 `/opt/backend/.env`는 지금처럼 사람이 직접 관리(2절)

### 실패했을 때 볼 것

- Actions 로그에서 `[deploy]`로 시작하는 줄을 먼저 본다. pull 실패인지 healthy 실패인지, 자동 되돌리기 결과가 바로 나온다
- 자세한 로그가 필요하면 VM에 접속해 `cd /opt/backend/compose && docker compose logs --tail 100 backend`를 본다

### 옛 방식에서 옮기기 (한 번)

- 첫 자동 배포 전에 `/opt/backend/app/compose.override.yaml`이 있으면 `/opt/backend/compose/`로 복사한다(복사하지 않으면 자동 배포된 컨테이너에 그 마운트·설정이 빠진다). 그 안의 `ports: !override` 줄은 이제 `compose.yaml`이 `127.0.0.1`로 묶으므로 없어도 된다. 옛 폴더는 첫 배포 실패 때 되돌리기용이므로 확인이 끝날 때까지 옛 override도 그대로 둔다
- compose 프로젝트 이름이 `5dots-backend`로 같아서 새 배포가 옛 `/opt/backend/app` 컨테이너를 그대로 이어받는다
- 첫 배포는 `.deployed-image`가 없어 자동 되돌리기가 안 되므로, 실패하면 `cd /opt/backend/app && docker compose up -d`로 옛 것을 다시 띄운다
- 새 방식이 정상 동작하는 것을 확인하면 `/opt/backend/app`, `/opt/backend/app.prev`, `/opt/backend/app.bad`, `/opt/backend/backend.tar.gz`, 옛 `/opt/backend/deploy-remote.sh`는 지워도 된다

## 6. 확인

VM의 `/opt/backend/compose` 폴더에서 `docker compose ps`·`logs`를 실행한다. `/health`만 키 없이 열리고, `/health/db`와 `/encounters/...`는 `x-api-key` 헤더가 필요하다. 키를 셸 기록에 남기지 않도록 먼저 입력받는다.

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
- 팀원 PC에서는 `https://<API 도메인>/health`(키 없이)로 확인한다. 다른 경로를 브라우저 주소창으로 열면 401이 정상이다
- 401이면 볼 것: 헤더 이름(`x-api-key`), `.env`의 `API_KEYS`와 같은 값인지, 앞뒤 공백
- `/health`가 503이면 집계표를 아직 읽는 중이거나 읽기에 실패한 것이다. `docker compose logs --tail 50 backend`에서 `집계표 읽기 완료` 또는 `집계표 읽기 실패: <표·열 이름>`을 본다
- **알려진 한계(04:00 재빌드 중 첫 읽기)**: 서버는 표를 다 읽은 뒤 `mart.data_version`을 다시 확인해 그 사이에 바뀌었으면 다시 읽는다. 하지만 KST 04:00 재빌드가 도는 동안 `data_version`은 재빌드가 모두 끝날 때 한 번만 바뀌므로, 그 도중에 서버가 처음 읽으면(배포·재시작) 이미 새로 만든 표와 아직 옛 표가 섞인 스냅숏을 받을 수 있다. 재빌드가 끝나 `data_version`이 바뀌면 다음 확인(1분 안)에서 다시 읽어 바로잡힌다. 그래서 04:00 KST 무렵의 배포는 피하는 것이 좋다
- `/health/db`가 503이면 볼 것: `.env`의 `CLICKHOUSE_URL`(사설 IP인지), DB 보안 그룹이 이 VM 보안 그룹을 허용하는지, 계정·비밀번호
- 환경 변수가 없거나 틀리면 컨테이너가 바로 멈추고 로그에 **키 이름만** 나온다(`환경 변수 설정 오류: ...`)

## 7. ClickHouse 적재 뒤 캐시 비우기

ClickHouse 적재 뒤에는 캐시를 비워야 새 데이터와 새 몬스터 목록이 보인다(안 하면 `CACHE_TTL_MS`, 기본 1시간 뒤). **미리 계산 JSON(Python 배치 결과)은 이미지에 들어 있으므로** `data/precomputed`에 커밋한 뒤 `main`에 머지해 자동 배포(또는 `Run workflow`)로 반영한다(새 컨테이너라 캐시도 비어 있다).

```bash
read -rs REVALIDATE_TOKEN   # 토큰을 붙여 넣고 Enter
printf 'x-revalidate-token: %s\n' "$REVALIDATE_TOKEN" | curl -s -X POST -H @- localhost:3000/admin/cache/clear   # {"cleared":<비운 항목 수>}
unset REVALIDATE_TOKEN
```

- 토큰이 없거나 틀리면 401. API 키로는 비울 수 없다. 자세한 것은 [ENV.md](./ENV.md#1-키-목록) 1절

## 8. 되돌리기

직전 이미지(`.previous-image`)로 다시 시작한다. 직전 이미지는 VM에 남겨 두므로 GHCR 로그인 없이 되며, 한 번 더 실행하면 다시 앞으로 돌아온다.

```bash
ssh -i <SSH 키> ubuntu@<백엔드 Tailscale IP> 'bash /opt/backend/compose/deploy-remote.sh --rollback'
```

- 특정 커밋으로 되돌리려면 VM에서 `cd /opt/backend/compose && bash deploy-remote.sh ghcr.io/<owner>/5dots-backend:<커밋 SHA>`를 실행한다(`Run workflow`는 고른 브랜치의 최신 커밋을 배포하므로 옛 커밋에는 이 방법을 쓴다)

### 스크립트 없이 할 때

`/opt/backend/compose/.env`의 `APP_IMAGE`를 원하는 이미지 태그로 고친 뒤 다시 띄운다.

```bash
cd /opt/backend/compose
nano .env   # APP_IMAGE=ghcr.io/<owner>/5dots-backend:<커밋 SHA>
docker compose up -d --no-build --wait
```

## 9. 나중에 바꿀 것

- 보안 그룹의 22(SSH) 포트는 Tailscale 접속 확인 뒤 닫는다(결정 대기)
