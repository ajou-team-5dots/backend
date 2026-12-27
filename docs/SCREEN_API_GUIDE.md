# 화면 API 개발 지시서

> 작성 2026-12-05 · 고침 2026-12-05(API 경로를 RESTful 이름으로 정리, 참고 자료를 GitHub에 올라간 것만으로 정리, 기간 합은 `range-agg`로 한다는 점과 함수 대응표 추가, API를 카드 단위로 나누고 필드 이름·캐시·프론트 호출 흐름 추가, 프론트 연결·보안 리뷰 반영, AI 구현 실험(N1~N25) 반영, 메타를 DB 뷰로, 정본을 SQL 집계표로)

이 문서의 근거는 GitHub에 올라간 것만 씁니다. 이 저장소(`dev`)와 데이터 저장소 [`ajou-team-5dots/data-analysis`](https://github.com/ajou-team-5dots/data-analysis)(비공개, 팀원만 열람, `main`)의 `dashboard_v3/`입니다.

## 1. 한 줄 요약

화면 3개(메인·던전 상세·몬스터 상세)의 카드 단위 API와 목록 API(`/catalog`)를 만든다. 하루 단위 집계표 9개를 서버 시작 때 메모리에 올려 `src/lib/range-agg`로 기간 합을 내고, 화면 값 계산은 데이터 저장소의 검증된 기준 구현을 그대로 옮긴다.

## 2. 전체 흐름

- **호출 경로**: Next.js(Vercel) → NestJS(이 저장소, EC2 Docker) → ClickHouse(EC2 DB, 사설망). 화면은 이 백엔드만 부르며, 모든 화면 API는 `src/security/api-key.guard.ts`의 API 키 인증(`x-api-key`)으로 보호한다.
- **집계표 출처**: EC2 ClickHouse의 `mart.daily_*` 표 9개. 매일 KST 04:00에 원본에서 다시 만들어지고, 모두 끝나면 `mart.data_version`의 갱신 시각이 바뀐다. 서버는 이 값을 60초마다 확인해 바뀌면 9개를 다시 읽어 새 `RangeAggregator`로 교체한다(`range-agg`에는 증분 갱신이 없다). 메타 뷰 6개(`mart.meta_*`, 6장 2번)도 같은 04:00 KST 갱신과 `mart.data_version`을 따르며, 집계표와 같은 읽기 안에서 함께 갱신한다.
  - 이 표들을 만드는 SQL(refreshable view 53개)과 운영 방법은 데이터 저장소 [`dashboard_v3/clickhouse/`](https://github.com/ajou-team-5dots/data-analysis/tree/main/dashboard_v3/clickhouse)에 있다. 값 형태: `day`는 교전 시작 KST 날짜(`Date`), `v`는 `Array(UInt64)`, `h`는 `Map(Int32, UInt64)`, `s`는 `Array(UInt64)`(해시 모음).
- **원시 테이블 금지**: 원시 `game_events` 테이블은 화면용으로 조회하지 않는다(팀 규칙). 교전 사실표 `mart.encounters`도 읽지 않는다(6장 1번). 화면은 `mart.daily_*`·`mart.meta_*`만 읽는다.

## 3. 입력 데이터: 하루 단위 집계표 9개

형식은 데이터 저장소 [`dashboard_v3/README.md`](https://github.com/ajou-team-5dots/data-analysis/blob/main/dashboard_v3/README.md) 6장이 기준이다. 날짜마다 "더할 수 있는 값"만 담는다. 값 종류는 `n` 숫자 합, `v` 칸별 건수 목록, `h` 값 분포(`[값, 건수, …]`, 시간은 0.1초 정수), `s` 플레이어 번호 모음이다.

| 표      | 키                                      | 값                                                                                                                      |
| ------- | --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `run`   | `di`, `kind`, `stage`                   | `n`, `died`, `encR`, `c[4]`(런 유형+짧은 런), `lb[5]`, `ab[3]`, `eb[4]`, `pm[8]`(첫 교전 전·후), `nf`, `tf[4]`, `tg[5]` |
| `encd`  | `di`, `kind`, `stage`                   | `enc`, `deaths`                                                                                                         |
| `diff`  | `di`, `scope`                           | `enc`, `deaths`, `kills`, `hpSum`, `hpN`, `ttk(h)`                                                                      |
| `prog`  | `di`                                    | `kill[6]`, `mine[4]`                                                                                                    |
| `polar` | `di`, `kind`, `stage`, `layer`          | `cells[60]`                                                                                                             |
| `mon`   | `di`, `monster`, `place`                | `enc`, `kills`, `deaths`, `solo`, `hpSum`, `hpN`, `ttk`·`lvl`·`durK`·`durU(h)`, `tbK[9]`, `tbU[9]`, `c11[6]`            |
| `monb`  | `di`, `monster`, `place`, `dim`, `band` | `enc`, `kills`, `deaths`, `dur(h)`, `pl(s)`                                                                             |
| `atk`   | `di`, `monster`, `place`, `ability`     | `use`, `hitUse`, `hit`, `multi`, `ev`, `ta[4]`, `pctSum`, `pct1Sum`, `dmg`, `kill`                                      |
| `unl`   | `di`, `monster`, `place`                | `unl[2]`                                                                                                                |

- `pl(s)`는 플레이어 번호 모음이다. **서로 다른 사람 수를 셀 때만 쓰고 응답·로그에 내보내지 않는다.**
- 크기: 9개 합계 43,188행, 색인 89ms·typed array 약 16.4MB([`src/lib/range-agg/README.md`](../src/lib/range-agg/README.md) 기준).
- ClickHouse 표는 날짜 열이 `di`(순번) 대신 `day`(날짜)다. 읽을 때 최소~최대 `day`로 날짜 목록을 만들고 순번 `di`로 바꿔 `DailyTable`에 넣는다.
- 메타(날짜 목록·기술 이름·몬스터 정보·백과 설정값·패치·드롭)는 집계표에 없다. DB 모드에서는 ClickHouse의 `mart.meta_*` 뷰 6개에서 읽는다(6장 2번). 파일 모드(8장)에서는 데이터 저장소의 미리 계산 배치(`beta_analysis/precompute/run.py --only v3`)가 집계표와 함께 만드는 메타 파일(`v3-meta.json` 등)을 쓴다. 실제 메타 파일에는 `label`·`kindKo`·`monInfo`·`codex`·`days`·`events`만 있고 `dataFrom`·`dataTo`·`generatedAt`·`tables`는 없을 수 있다.

## 4. 기준 구현 (이걸 옮긴다)

**기간 합(집계)은 이 저장소의 `src/lib/range-agg`로 한다.** 기준 구현에서 옮기는 것은 "무엇을 더해 어떤 값으로 만드는지"(화면 함수)뿐이다. 새로 식을 짜지 않는다. 단, 일부 항목은 기준 구현과 일부러 다르게 응답한다(7장 「기준 구현과 일부러 다르게 하는 곳」).

- **계산 기준**: [`dashboard_v3/backend/period.py`](https://github.com/ajou-team-5dots/data-analysis/blob/main/dashboard_v3/backend/period.py)의 `home`·`dungeon`·`monster` 함수 3개. 입출력 형식은 `dashboard_v3/README.md` 5장. 몬스터 기본 정보 카드는 [`dashboard_v3/backend/export_web.py`](https://github.com/ajou-team-5dots/data-analysis/blob/main/dashboard_v3/backend/export_web.py)와 `dashboard_v3/frontend/monster.js`의 기본 정보 부분.
- **옮기지 않는 부분(=`range-agg`가 대신함)**: `period.py`의 집계 도우미 `agg`·`one`·`add`·`zero`·`median`은 다시 만들지 않는다.

  - **`agg(t, dis, where, by)` / `one(t, dis, where)`** → `agg.agg({ table, days: { lo, hi }, where, by, sums, distinct })`. 더할 `n`·`v` 값은 `sums`에 모두 적는다(빠뜨리면 오류 없이 `0`·`[]`가 나온다). `one`은 `by: []`이고, 맞는 행이 없으면 묶음이 하나도 없으므로 `agg.agg(...)[0] ?? EMPTY_GROUP`으로 받는다.
  - **날짜 순번 목록 `dis`** → `days: { lo: dis[0], hi: dis[dis.length - 1] }`. `window`·`padded7`·`prev_window`·`scope=all`이 만드는 날짜는 늘 연속 구간이다. 비교 기간은 `prev_window`를 그대로 옮기지 않고 5장 「비교 기간」 규칙(`resolveCompare`)을 따른다. 기본 B가 첫날 앞으로 잘리면(`prev_window`라면 잘린 목록) API는 빈 B로 보고 `days: undefined`를 넘겨 `EMPTY_GROUP`을 쓴다(7장).
  - **`where` 람다** → 조건 목록(모두 만족 = and). `==` → `eq`, `!=` → `ne`, `in` → `in`, `startswith` 제외 → `notPrefix`. 비교는 `===`라 키 값의 형을 표와 맞춘다(`stage`·`layer`·`band`는 숫자). 같은 등급 비교 대상(`grade_key`)은 `monInfo`로 몬스터 목록을 먼저 만들어 `in`으로 거른다. 단 이 몬스터의 등급이 `(None, None)`이면 `monInfo`에 없는 몬스터도 같은 등급이므로, 다른 등급 몬스터 목록을 `notIn`으로 뺀다.
  - **합 결과 `['enc']`, `['c']`, `len(v['pl'])`** → `group.n('enc')`, `group.v('c')`, `group.distinct('pl')`. `v`는 행이 없으면 `[]`이므로 `a['c'] or [0] * 4`는 `c.length ? c : [0, 0, 0, 0]`으로 옮긴다.
  - **`median(h, scale)`, 분포 건수 `sum(h.values())`** → `group.hist(...).median(scale)`, `group.hist(...).total()`. 두 분포를 합친 중앙값(`durK`+`durU`)은 `group.hist('durK', 'durU')`. 계산 방식(짝수면 가운데 두 값 평균, 비면 `null`)은 같다. **`range-agg`는 반올림하지 않으므로** `r4`로 소수 넷째 자리까지 반올림한다.
  - **하루씩 부르는 반복 `one(t, [i], …)`**(`home_trend`·`dg_recent`·몬스터 일별 추이) → 날마다 부르지 않고 `by`에 날짜 열(`di`)을 넣어 한 번에 묶는다(예: `by: ['di', 'kind']`). 결과에 없는 날은 `EMPTY_GROUP`으로 채운다. 단계별 행(`dg_rows`)과 위치 지도도 `by: ['stage']`·`by: ['stage', 'layer']` 한 번으로 묶는다. `home_progress`는 `prog`를 `by: ['di']`로 더하고 없는 날은 0으로 채운다.
  - **묶음 순서(파이썬 dict 순서)** → 동점 처리가 순서에 달린 곳은 `ordered: true`를 준다: `dungeon`의 `monTable`, `monster`의 비교 단위 `U`(`me_place` 고르기·평균), 기술 목록 `A`. `having`으로 교전 30회 미만을 미리 뺄 때는 이 몬스터의 장소가 남도록 `orKey: { col: 'monster', value: m }`을 붙인다.

- **옮기는 부분**: 기간 계산(`window`·`padded7`·`prev_window`), 값 만들기(`rate`·`per_day`·`pct_vec`·`r4`·`dlabel`), 화면별 조립(`home_*`·`diff_vals`, `dg_*`, `mon_unit`·`unit_metrics`·`grade_key`·`skill_name`, `bench` 안의 `med` 등). `med`는 분포가 아니라 값 목록의 중앙값이라 `range-agg`로 대신하지 않고 그대로 옮긴다.
- **TypeScript로 옮길 때**: 같은 계산의 JavaScript판 [`dashboard_v3/frontend/period.js`](https://github.com/ajou-team-5dots/data-analysis/blob/main/dashboard_v3/frontend/period.js)를 기준으로 한다(데이터 저장소 `precompute/README.md` 「대시보드 v3」). `period.js`와 `period.py`는 107가지 경우 결과가 같다.
- 속도 참고(`dashboard_v3/README.md` 4장, 12/04 측정): `period.py` 요청 한 번 계산이 가장 느린 경우 메인 21ms, 던전 55ms, 몬스터 222ms. 집계표를 메모리에 올리는 시간 0.14초(시작할 때 한 번).

### 화면 계산 규칙 (`dashboard_v3/README.md` 3장, 12/03 결정)

기간 선택은 **매일(날짜별) 보기**로 확정(12/05)됐다. 기준 구현의 조회 기간은 끝 날짜 `end` + 일수 `n`이고, API에서는 `to`·`days`로 받는다(5장).

| 항목      | 규칙                                                                                                                                                                                                                                                               |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 건수      | 기간 합 ÷ 기간 일수 (일평균)                                                                                                                                                                                                                                       |
| 비율      | 기간 합 ÷ 기간 합 (날마다 비율의 평균이 아님)                                                                                                                                                                                                                      |
| 중앙값    | 기간의 값 분포(`h`)를 합친 뒤 중앙값(`period.py`의 `median`, 소수 넷째 자리 반올림)                                                                                                                                                                                |
| 표본 표시 | 교전 30회 미만 칸은 흐리게(`low: true`)                                                                                                                                                                                                                            |
| 패치 날짜 | 날짜 축 점선 표시용. 정본은 `mart.meta_patches` 4개(10/14·10/15·10/22·11/17, `period.py`의 `EVENTS`와 같음). 데이터 범위 안 패치만 오래된 순으로 쓴다(옛 메타 `events` 3개는 11/17 대개편이 빠져 쓰지 않음). 파일 모드는 같은 4개를 코드 상수로 둔다(6장 2번, 8장) |

## 5. 만들 API (RESTful 경로, 카드 단위)

**원칙: 카드 하나 = 호출 하나.** 화면 카드마다 따로 바꾸는 조작(계산 범위 `scope`, 준비 상태 축 `by`, 비교 집단 `peers`, 비교 기간)이 있다. 화면 전체를 한 응답으로 주면 토글 하나에 모든 카드를 다시 계산·전송하므로, 카드가 실제로 쓰는 쿼리만 받는 경로로 나눈다. 화면을 열 때는 그 화면의 카드들을 동시에 부르고, 카드 안 조작을 바꾸면 그 카드만 다시 부른다.

- 경로는 자원 이름(명사)으로 짓고 동사를 넣지 않는다. 접두어 없이 둔다. 모두 `GET`(읽기 전용)이다.
- 응답 필드 이름은 뜻이 드러나게 짓는다. 기준 구현의 그래프 번호(`m78`, `m345` 등)는 쓰지 않고, 대조 테스트에서 이름 대응표와 「기준 구현과 일부러 다르게 하는 곳」(7장)을 적용해 비교한다.
- 모든 응답에 `dataVersion`(집계표 버전, 아래 「캐시와 버전」)과 `period`(`{ from, to, days }`)를 넣는다. `period`는 카드가 실제로 더한 기간이다(`scope=all`이면 전체 날짜). 예외: 던전 `trend`는 `scope`가 없어 늘 조회 기간이고, 몬스터 `outcomes`는 `summary`·`daily`가 조회 기간이라 늘 조회 기간이다. 기간이 없는 `/catalog`·`/monsters/{monsterId}`에는 `period`가 없다. `scope`를 받는 경로는 `scope`도 넣는다.
- 비교 기간 B를 받는 던전·몬스터 카드 8개는 `comparePeriod`(B의 `{ from, to, days }`)와 `compare`(그 카드의 핵심 값을 B로 계산한 것)를 더 넣는다. 기존 필드는 그대로 A(조회 기간) 값이다. 규칙은 아래 「비교 기간」.
- **응답 타입은 이 저장소 `src/types/screen-api.ts`가 기준이다.** `frontend` 저장소는 이 파일을 복사해 쓴다.

| 경로                                   | 화면 · 카드                          | 쿼리 (공통 `to`·`days` 외)                                           | 기준 구현                                                      |
| -------------------------------------- | ------------------------------------ | -------------------------------------------------------------------- | -------------------------------------------------------------- |
| `GET /catalog`                         | 앱 시작 (날짜·던전·몬스터 목록)      | 없음 (`to`·`days`도 없음)                                            | `mart.meta_*`(파일 모드는 메타 파일), `KINDS`, `export_web.py` |
| `GET /overview`                        | 메인: 추이 · 진행 현황 · 플레이 양상 | 없음                                                                 | `home()`의 `trend`·`progress`·`play`                           |
| `GET /overview/difficulty`             | 메인: 특정 기간과 달라진 난이도      | B                                                                    | `home()`의 `diff`                                              |
| `GET /dungeons/{dungeonId}/trend`      | 던전: 최근 변화                      | `stage?`, B                                                          | `dungeon()`의 `recent`                                         |
| `GET /dungeons/{dungeonId}/players`    | 던전: 입장한 플레이어                | `scope?`, B                                                          | `level`, `armor`                                               |
| `GET /dungeons/{dungeonId}/flow`       | 던전: 활동과 전투 흐름               | `scope?`, `stage?`, B                                                | `runType`, `encPerRun`, `sankey`, `toFirst`, `toNext`          |
| `GET /dungeons/{dungeonId}/deaths`     | 던전: 사망이 집중된 조건과 공간      | `scope?`, `stage?`, `mapStage?`, B                                   | `deathRuns`, `polar`                                           |
| `GET /dungeons/{dungeonId}/monsters`   | 던전: 몬스터별 점검                  | `scope?`, `stage?`, B                                                | `monTable`                                                     |
| `GET /monsters/{monsterId}`            | 몬스터: 기본 정보 카드               | 없음 (`to`·`days`도 없음)                                            | `export_web.py`의 `monInfo`·`codex`·`reward`·`places`          |
| `GET /monsters/{monsterId}/outcomes`   | 몬스터: 전투 결과와 최근 변화        | `scope?`, `area?`·`stage?`, B                                        | `monster()`의 `kpi`, `m78`, `m910`, `m11`                      |
| `GET /monsters/{monsterId}/comparison` | 몬스터: 다른 몬스터와의 차이         | `scope?`, `area?`·`stage?`, `peers?`, `compareArea?`·`compareStage?` | `m2`                                                           |
| `GET /monsters/{monsterId}/readiness`  | 몬스터: 준비 상태와 전투 결과        | `scope?`, `area?`·`stage?`, `by?`, B                                 | `m345`                                                         |
| `GET /monsters/{monsterId}/abilities`  | 몬스터: 공격 패턴별 부담             | `scope?`, `area?`·`stage?`, B                                        | `m6`                                                           |

- 던전 `players`·`flow`의 단계별 막대(`level`, `armor`, `runType`, `encPerRun`, `toFirst`, `toNext`)와 `deathRuns`는 늘 전체 단계 줄(`stage 0`)과 2~5단계 줄을 모두 준다. 고른 단계 강조는 프론트가 한다. 단계별 막대 줄마다 `n`(그 막대 표본 수 = 벡터 합)과 `low`(`n < 30`)를 넣는다. `eb`·`tf`·`tg`는 교전이 있는 런 같은 부분 집합이라 실데이터 544줄 중 129줄에서 런 수와 다르고 `lb`도 3줄이 다르므로, 런 수가 아니라 그 막대 벡터의 합을 `n`으로 쓴다(`runType`은 `c` 4칸 합 = 런 수).
- 던전 `stage`가 바꾸는 값은 `trend`, `sankey`, `polar`, `monTable`뿐이다. 그래서 단계를 바꾸면 `trend`·`flow`·`deaths`·`monsters`만 다시 부르고 `players`는 다시 부르지 않는다(`players`는 `stage`를 받지 않는다).
- 표의 B = 비교 기간 `compareTo?`·`compareDays?`(아래 「비교 기간」). `/catalog`, `/overview`, `/monsters/{monsterId}`, `/monsters/{monsterId}/comparison`은 B를 받지 않는다(보내면 모르는 쿼리처럼 버린다).
- 몬스터 `outcomes`의 `summary`·`daily`는 `scope`를 무시한다. `summary`는 늘 조회 기간, `daily`는 늘 조회 기간을 7일 이상으로 채운 구간(`padded7`)이다. `scope`는 `duration`·`unkilledEnd`에만 적용한다.

### 식별자

- `dungeonId`: `forest`(숲) · `mountain`(바위산) · `mine`(광산) · `nether`(네더). 기준 구현은 한글 이름(`'숲'` 등)을 키로 쓰므로 서버 안에서 바꿔 넘긴다.
- **응답 안의 던전 키도 모두 `dungeonId`다.** `overview`의 `trend.kinds`·`play.kinds` 키는 `forest`·`mountain`·`mine`·`nether`, `difficulty.rows[].scope`는 `all`(던전 전체) 또는 `dungeonId`다. 한글 이름은 `/catalog`의 `dungeons[].name`으로만 준다.
- 몬스터 장소의 `area`: `field`(필드, `stage=0`만) · `unknown`(1단계, 던전 종류 모름, `stage=1`만) · `dungeonId`(`stage` 2~5). 기준 구현 `place`(`'필드|0'`, `'숲|3'` 등, 종류 모름은 `'종류 모름'`으로 시작)와 서버 안에서 바꾼다.
- `monsterId`: 데이터의 몬스터 id 그대로(`^[a-z0-9_]{1,64}$`, 예: `small_zombie`).
- `role`·`grade`: 기준 구현 `monInfo`(DB 모드는 `mart.meta_monsters`)의 `role`·`tier`. `role` = `mob`(일반) · `midboss`(중간 보스) · `boss`(보스) · `summon`(보스 소환물), `grade` = `weak`(약함) · `medium`(보통) · `strong`(강함) · `boss`(보스) · `summon`(보스 소환물 4종의 `tier`). 값을 다른 이름으로 바꾸지 않는다. `meta_monsters`에 없는 몬스터는 둘 다 `null`.
- 없는 `dungeonId`·`monsterId`는 `404`, 형식이 틀린 입력은 `400`, API 키가 없거나 틀리면 `401`, 집계표를 아직 못 읽었으면 `503`(`Retry-After` 헤더 포함). `monsterId`의 404 기준은 `/catalog` 목록(교전 30회 이상)이 아니라, `mart.daily_mon`에 한 번이라도 나오거나 `mart.meta_monsters`(파일 모드는 `monInfo`)에 있는 몬스터면 `200`, 나머지는 `404`다.
- 오류 본문은 Nest 기본 `{ statusCode, message, error }`이다. 프론트는 그 카드에만 오류를 보인다.

### 공통 쿼리

| 쿼리    | 필수 | 형식                    | 기준 구현 이름 | 설명                                                                         |
| ------- | ---- | ----------------------- | -------------- | ---------------------------------------------------------------------------- |
| `to`    | 필수 | `YYYY-MM-DD`            | `end`          | 조회 기간 끝 날짜. 데이터에 없는 날짜면 `400`                                |
| `days`  | 필수 | 정수 1~400              | `n`            | 조회 일수. 첫날 앞은 잘린다                                                  |
| `scope` | 선택 | `period`(기본) \| `all` | `view`\|`all`  | 이 카드를 조회 기간으로 계산할지 전체 날짜로 계산할지                        |
| `v`     | 선택 | `^[0-9a-f]{12}$`        | 없음           | 프론트가 아는 `dataVersion`. 캐시용(아래 「캐시와 버전」). 값 계산에는 안 씀 |

비교 기간 쿼리 `compareTo`(`YYYY-MM-DD`)·`compareDays`(정수 1~400)는 B를 받는 경로에서만 쓴다(기준 구현 `cmpEnd`·`cmpN`). 둘 다 주거나 둘 다 생략한다.

몬스터 장소 쿼리: `area`와 `stage`(정수) = 기준 구현 `place`. 둘 다 생략하면 전체(`'전체'`). `area`를 주면 `stage`도 필수이고, `area` 없이 `stage`만 주면 `400`이다. 이 몬스터가 나온 적 없는 장소면 `404`가 아니라 값이 0인 응답을 준다.

기준 구현의 날짜는 `'MM/DD'`이다. API는 연도가 있는 ISO 날짜(`YYYY-MM-DD`)를 받고 돌려주며, 서버 안에서만 바꾼다(URL에 `/`가 들어가지 않게).

### 입력 검증

모든 쿼리와 경로 매개변수는 zod로 검증한다. 모르는 쿼리는 버린다.

- `days`·`compareDays`: 문자열을 `^\d{1,3}$`로 먼저 확인한 뒤 1~400인지 본다. `z.coerce.number()`만 쓰지 않는다(`0x10`, `1e2`, 앞뒤 공백이 통과한다).
- `v`: `^[0-9a-f]{12}$`가 아니면 `400`.
- 정해진 값만 받는 쿼리: `scope`(`period`·`all`), `by`(`weapon`·`level`·`armor`), `peers`(`grade`·`area`), 던전 `stage`·`mapStage`(2~5).
- 몬스터 `area`·`stage`: 장소 형식이 틀리면 `400`(`field`는 0, `unknown`은 1, 던전은 2~5). 몬스터별 `places`로 검증하지 않는다(나온 적 없는 장소면 값이 0인 응답).
- `compareArea`·`compareStage`: 둘 다 있거나 둘 다 없어야 하고, 던전과 2~5단계만 받는다(기준 구현의 비교 단위는 필드와 종류 모름 장소를 뺀다).
- `compareTo`·`compareDays`: 둘 다 있거나 둘 다 없어야 한다. `compareTo`가 데이터에 없는 날짜면 `400`(`잘못된 입력: compareTo`). 아래 「비교 기간」 규칙을 어기면 `400`(`잘못된 입력: compareTo, compareDays`).
- **검증 오류 메시지는 필드 이름만 적고, 받은 값을 되풀이하지 않는다.** 경로 매개변수도 `{ dungeonId }`처럼 객체로 검사해 메시지가 `잘못된 입력: dungeonId`처럼 필드 이름을 담게 한다(문자열 하나를 검사하면 경로가 비어 필드 이름이 안 나온다). 형식(`^[a-z0-9_]{1,64}$`)은 맞지만 없는 id는 `404`다.

### 비교 기간

최종 기획(12/11)의 조회 기간 A와 비교 기간 B. 헤더에서 두 기간을 정하고, 메인·던전·몬스터 화면을 오가도 둘 다 유지한다. 규칙은 `src/daily/period.ts`의 `resolveCompare` 하나가 정한다.

- **B는 A와 같은 일수(`compareDays = days`)이고, 모든 날짜가 데이터 안에 있으며, A의 첫날보다 앞에서 끝난다**(겹침 금지, A 뒤·미래 금지). 어기면 `400 잘못된 입력: compareTo, compareDays`.
- **B를 생략하면 A 바로 앞 `days`일**이다. 그 날짜가 모두 데이터 안에 있지 않으면(A가 데이터 앞쪽이라 B가 잘림) B는 비어 있다. 잘린 B로 계산하지 않는다(일수가 A와 달라지므로, 7장).
- B가 비었거나 카드가 `scope=all`이면 `comparePeriod: null`, `compare: null`이다. `scope=all`이어도 B 쿼리는 검사한다(틀리면 `400`).
- `compare`는 **그 카드를 B 날짜(`to = B 끝`, `days = B 일수`)로 부른 응답의 핵심 값과 같다.** 단위 테스트가 카드마다 이것을 확인한다. 예외는 카드별 설명에 적는다(일별 축은 늘리지 않음, 지도 단계·표 행은 A 기준).
- 증감은 **A − B**로 통일한다. 비율 지표는 %p, 처치 시간은 초처럼 그 지표의 단위다. 던전·몬스터 카드는 A·B 값만 주고 증감은 프론트가 뺀다. `/overview/difficulty`는 칸마다 `diff`(A − B)를 준다.
- 일별 카드(던전 `trend`, 몬스터 `outcomes.daily`)는 **Day N으로 맞춘다.** `compare`의 일별 배열은 B 자기 날짜만(`B 일수`칸, 7일로 늘리지 않음) 담고, B의 Day 1은 첫 칸이다. A의 Day 1은 `viewFrom`이다(A 축은 지금처럼 7일 이상으로 늘어날 수 있다).

| 경로                       | `compare`                                                                                                                                                                                                                                                                                  |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `/dungeons/{id}/trend`     | `{ days[], enc[], runs[], death[], deathN[], events[] }`: B 날짜만                                                                                                                                                                                                                         |
| `/dungeons/{id}/players`   | `{ level, armor }`                                                                                                                                                                                                                                                                         |
| `/dungeons/{id}/flow`      | `{ runType, encPerRun, sankey, toFirst, toNext }` (`sankey`도 같이 준다. 화면은 지금 A만 쓴다)                                                                                                                                                                                             |
| `/dungeons/{id}/deaths`    | `{ deathRuns, map }`. **B 지도의 단계는 A의 `map.stage`로 고정**(B만 보고 고르면 단계가 달라질 수 있다)                                                                                                                                                                                    |
| `/dungeons/{id}/monsters`  | `{ rows: [{ monster, encPerDay, death100, ttk, hp, level, low }] }`. **A의 `rows`와 같은 순서·길이**로 몬스터 id에 맞춘다. B에 없으면 `encPerDay: 0`, 나머지 `null`, `low: true`                                                                                                           |
| `/monsters/{id}/outcomes`  | `{ daily, duration, unkilledEnd }`. `summary`(KPI)는 A만. `daily`는 B 날짜만(`viewFrom` = B 첫날)                                                                                                                                                                                          |
| `/monsters/{id}/readiness` | `{ bands }`. 참조선 `overall`은 A만                                                                                                                                                                                                                                                        |
| `/monsters/{id}/abilities` | `{ rows }`. **A의 `rows`와 같은 순서·길이**로 공격 id에 맞춘다. `bench`(동등급 중앙값)는 B 기간으로 따로 계산한다. B에 쓰지 않은 공격은 `use: 0`·`hit: 0`, `hitRate`·`pct`·`pct1`·`multiShare`·`evPerHit`는 `null`, `useShare`·`dmgShare`는 B 합계에 대한 비중(B에 아무것도 없으면 `null`) |

### 경로별 쿼리·응답

**패치·날짜 공통**: 패치는 어디서나 `{ date: 'YYYY-MM-DD', label }`이다. 카드의 `events`에는 그 카드 가로축 안의 패치만 오래된 순으로 넣는다. DB 모드에서는 날짜가 ClickHouse `day`(`Date`, `mart.meta_days`) 기준이고, 메타의 `'MM/DD'` 문자열에 연도를 붙여 해석하지 않는다(파일 모드의 연도 해석은 8장). 응답 안의 다른 날짜도 모두 `YYYY-MM-DD`다.

**`GET /catalog`**: `{ dataVersion, dates: { from, to, list: ['YYYY-MM-DD', …] }, patches: [{ date, label }], dungeons: [{ id, name, stages: [2, 3, 4, 5] }], monsters: [{ id, name, role, grade, places: [{ area, stage }] }] }`. 날짜 목록은 집계표의 최소~최대 `day`, 던전 1단계는 던전 구분이 안 돼 뺀다. 몬스터 목록은 전체 날짜 교전 30회 이상(`export_web.py`의 `MIN_MON`), `places`는 `/monsters/{monsterId}`와 같은 기준이다. 날짜·패치·몬스터 정보는 DB 모드에서 `mart.meta_days`·`mart.meta_patches`·`mart.meta_monsters` 뷰에서 읽는다(6장 2번, 파일 모드는 8장).

**`GET /overview`**: `{ trend, progress, play }`

- `trend`(던전별 전투 추이): `{ days[], kinds: { [dungeonId]: { enc[], runs[], death[], deathN[[사망, 교전]] } }, events[] }`
- `progress`(처치·채집 진행 현황): `{ days[], kill[날][6], mine[날][4] }`
- `play`(던전별 플레이 양상): `{ kinds: { [dungeonId]: { pct[3], n[4], classifiedPerDay, shortPerDay } } }`

**`GET /overview/difficulty`**: 쿼리 `compareTo?`, `compareDays?`(위 「비교 기간」 규칙). 응답 `{ comparePeriod: { from, to, days } | null, compare, rows: [{ scope, cells: { death|kill|ttk|hp: { view, cmp, nView, nCmp, diff, low } } }] }` (`scope` = `all` + 4개 `dungeonId`). B의 날짜는 다른 카드처럼 `comparePeriod`로 준다. `compare`는 같은 값을 담은 옛 이름이며 지금 화면을 위해 남겨 두었다(deprecated, 새 코드는 `comparePeriod`를 쓴다). B가 비면 `comparePeriod`·`compare`가 `null`, 칸마다 `cmp`·`diff`는 `null`, `low: true`다.

- `diff`는 **A − B 절대 차**다(`view − cmp`): `death`는 교전 100번당 사망 횟수의 차이(%p), `kill`·`hp`는 %p, `ttk`는 초. 한쪽이 `null`이면 `null`. 기준 구현은 상대 %(`(view − cmp) ÷ cmp × 100`)라서 대조 테스트에서 바꿔 비교한다(7장).
- 난이도 카드의 "평소" 판정 같은 표시 기준값은 API가 주지 않는다. 화면 쪽 규칙이다.

**던전 카드** (`stage?` = `2`~`5`, 생략하면 전체 단계 = 기준 구현 `stage=0`):

- `trend`: `{ days[], viewFrom, enc[], runs[], death[], deathN[[사망, 교전]], events[] }`. B는 「비교 기간」 표처럼 B 날짜만(Day N)
- `players`: `{ level, armor }`, 줄마다 `{ stage, pct[], nPerDay, n, low }` (`stage 0` = 전체)
- `flow`: `{ runType, encPerRun, sankey, toFirst, toNext }`. `runType` 줄마다 `{ stage, pct[3], nPerDay, shortPerDay, n, low }`, `encPerRun`은 1–5 · 6–20 · 21–50 · 51회 이상 비율, `sankey`는 `{ entry, pre[3], post[4], links, perDay, foughtShare }`, `toFirst`·`toNext`는 시간 구간 비율. `encPerRun`·`toFirst`·`toNext` 줄도 `{ stage, pct[], nPerDay, n, low }`
- `deaths`: `{ deathRuns: [{ stage, rate, died, n }], map: { stage, layers: [이동[60], 교전 시작[60], 사망[60]], totals, outer } }` (기준 구현 `polar`, 고리 5 × 방향 12). `mapStage?`는 `stage`를 생략했을 때 지도에 보일 단계(기준 구현 `polarStage`). `stage`가 있으면 `mapStage`는 무시한다. **프론트는 `mapStage`를 쓰지 않는다**(카드 안 조작 없음, frontend #90). 화면의 지도 단계는 헤더의 던전 단계 `stage`가 정하고, 단계가 "전체"라 `stage`가 없으면 이동 기록이 가장 많은 단계를 보인다. API는 `mapStage`를 그대로 받는다.
  - 방향은 12칸으로 고정이다. 디자인이 8방향을 원하면 집계표 정의(`polar`)부터 바꿔야 한다(`확인 필요`, `frontend` #13).
- `monsters`: `{ rows: [{ monster, name, role, grade, encPerDay, death100, ttk, hp, level, low }] }`. 보스 소환물(`role=summon`)을 뺀 모든 줄을 교전 많은 순으로 준다. 검색·필터·정렬·더 보기는 프론트가 한다.

**몬스터 카드**:

- `GET /monsters/{monsterId}`(기본 정보 카드): `{ id, name, role, grade, codex: { maxHp, attackDamage, attackInterval, attackRange, detectionRange, pursuitRange, movementSpeed }, drops: [{ name, rarity, p, q }], places: [{ area, stage, enc }] }`
  - `codex`: 백과 설정값(`mart.meta_codex`, 파일 모드는 메타 `codex`). 메타에 있으면 교전 수와 관계없이 채우고, NULL·없는 값은 `null`.
  - `drops`: 드롭 아이템. `p` = 처치당 드롭 확률, `q` = 떨어질 때 개수(기준 구현 `qtyWhenDropped`). DB 모드에서는 `mart.meta_drops`에서 `i` 순서로 채우고, 파일 모드는 메타 파일에 `reward`가 있으면 쓰고 없으면 `[]`다. `p`·`q`가 NULL인 항목(백과에는 있지만 로그에 한 번도 나오지 않은 아이템 4개)은 뺀다(응답 계약 `p: number`, `q: number`를 지키고, 0을 넣으면 "드롭되지 않음"으로 잘못 읽히기 때문). 교전 30회 기준 없이 뷰에 있는 몬스터면 채우므로 `/catalog`에 없는 몬스터 카드에도 드롭이 나올 수 있다(7장 「기준 구현과 일부러 다르게 하는 곳」).
  - `places`: 전체 날짜 `mon` 교전 합으로 장소별 교전 수. 20회 이상 장소만(`export_web.py`의 `MIN_PLACE`), 교전 많은 순.
- `outcomes`: `{ summary, daily, duration, unkilledEnd }`
  - `summary`(기준 구현 `kpi`, 핵심 숫자): 일평균 교전 · 100교전당 사망 · 처치율과 각 합. 늘 조회 기간
  - `daily`(`m78`, 교전 수와 플레이어 사망 비율): `{ days[], viewFrom, day: [{ enc, deaths, kills, death }], events[] }`. 늘 `padded7`
  - `duration`(`m910`, 처치 여부별 교전 지속 시간): `killed`·`unkilled` 각각 `{ n, share, median, pct[9] }`
  - `unkilledEnd`(`m11`, 처치하지 못한 교전은 어떻게 끝났나?): `{ n[6], pct[6] }`
- `comparison`(`m2`): `{ peers, compareArea, compareStage, meArea, meStage, units, me: { enc, encPerDay, death100, killRate, ttk, level }, metrics: { encPerDay|death100|killRate|ttk|level: { min, max, mean, me, vsMean } | null } }`
  - 쿼리 `peers` = `grade`(기본, 같은 등급 = `role`·`grade`가 둘 다 같음) \| `area`(같은 장소) = 기준 구현 `group`. `compareArea`·`compareStage` = `cmpPlace`이고, `peers=area`에서 생략하면 `meArea`·`meStage`를 쓴다. `peers=grade`이면 요청의 `compareArea`·`compareStage`는 무시하고 응답의 `compareArea`·`compareStage`에 `meArea`·`meStage`를 넣는다.
  - `meArea`·`meStage`: 이 몬스터 값의 장소(기준 구현 `mePlace`). 장소가 전체면 교전이 가장 많은 장소다. 그 장소 키를 API 모양으로 바꿀 수 없으면(예: 던전 1단계 `'숲|1'`) 비교는 서버 안에서 원래 키로 하고, 응답의 `meArea`·`meStage`는 `null`이다(`peers=area`에서 비교 장소를 생략했으면 `compareArea`·`compareStage`도 `null`). #38을 만들 때 실데이터의 장소 키 18개는 모두 바뀌었다.
  - `metrics.*`: 비교 대상이 없거나 이 몬스터 값이 없으면 `null`.
- `readiness`(`m345`): `{ by, bands: [{ band, enc, encPerDay, players, death100, killRate, dur, low }], overall }`. 쿼리 `by` = `weapon`(기본) \| `level` \| `armor` = 기준 구현 `dim`(`wi`·`lb`·`at`). `overall`은 카드 `scope`의 기간(카드 안 다른 값과 같은 기간)으로 계산한다.
  - `players`(서로 다른 플레이어 수)가 5명 미만이면 `players: null`, `low: true`로 준다(교전 0인 칸도 `null`). 교전 30회 미만이라서 `low`인 것과는 별개 조건이다(둘 중 하나면 `low`).
  - 이 규칙은 **표본 표시용**이다. 몇 명 안 되는 플레이어의 결과라는 것을 흐리게 보이게 하려는 것이고, 소수 플레이어 보호(값 가림)가 목적이 아니다. 그래서 같은 칸의 `enc`·`encPerDay`·`death100`·`killRate`·`dur`는 그대로 준다. 이 값들은 칸 전체의 합·비율·중앙값이고 플레이어를 가리키는 값(지갑 주소 등)이 없으며, 기준 구현도 사람 수와 함께 그대로 보인다. 소수 플레이어 보호가 필요해지면 같은 칸 값도 함께 가려야 한다(`확인 필요`, #38).
- `abilities`(`m6`): `{ rows: [{ ability, name, kind, use, useShare, dmgShare, hitRate, pct, pct1, hit, multiShare, evPerHit, bench: { n, same, hitRate, pct } }] }`

### 배열 칸 순서

판정 순서와 칸 순서가 다를 수 있다. 응답 배열은 아래 칸 순서를 따른다.

| 필드                                   | 칸 순서                                                                                                                                                                                                                                                       |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `overview.progress.kill[날][6]`        | 필드 · 1단계 · 2단계 · 3단계 · 4단계 · 5단계                                                                                                                                                                                                                  |
| `overview.progress.mine[날][4]`        | 일반 · 고급 · 희귀 · 유일                                                                                                                                                                                                                                     |
| `overview.play.kinds[].pct[3]`         | 수집 위주 · 섞임 · 전투 위주 (`n[4]`는 이 셋 + 짧은 런)                                                                                                                                                                                                       |
| `players.level[].pct[5]`               | 1–49 · 50–79 · 80–99 · 100 · 101 이상                                                                                                                                                                                                                         |
| `players.armor[].pct[3]`               | 없음 · 일부 착용 · 6칸 모두                                                                                                                                                                                                                                   |
| `flow.runType[].pct[3]`                | 수집 위주 · 섞임 · 전투 위주                                                                                                                                                                                                                                  |
| `flow.encPerRun[].pct[4]`              | 1–5회 · 6–20회 · 21–50회 · 51회 이상                                                                                                                                                                                                                          |
| `flow.toFirst[].pct[4]`                | 30초 이하 · 30초–1분 · 1–3분 · 3분 초과                                                                                                                                                                                                                       |
| `flow.toNext[].pct[5]`                 | 10–30초 · 30초–1분 · 1–3분 · 3분 초과 · 다음 없음                                                                                                                                                                                                             |
| `flow.sankey.pre[3]`                   | 바로 전투(채굴 없이 교전) · 채굴 뒤 전투 · 교전 없음                                                                                                                                                                                                          |
| `flow.sankey.post[4]`, `links[2][4]`   | 채굴 · 다음 전투 · 퇴장 · 사망 (`links[앞][뒤]`, 앞 = `pre`의 앞 두 칸)                                                                                                                                                                                       |
| `deaths.map.layers[3][60]`             | 층: 이동 · 교전 시작 · 사망. 칸 = 고리 × 12 + 방향. 고리 0–32 · 32–128 · 128–256 · 256–384 · 384 이상(블록, 던전 입구 기준). 방향 0 = 북쪽(−z), 시계 방향 30도씩(각 칸은 중심 ±15도, 3 = 동쪽(+x), 6 = 남쪽, 9 = 서쪽). `totals[3]`·`outer[3]`도 같은 층 순서 |
| `outcomes.duration.*.pct[9]`           | 1초 미만 · 1–2초 · 2–3초 · 3–5초 · 5–10초 · 10–20초 · 20–30초 · 30–60초 · 60초 넘게                                                                                                                                                                           |
| `outcomes.unkilledEnd.n[6]`·`pct[6]`   | 사망 · 던전을 나감 · 거리 이탈 · 다른 몬스터와 싸움 · 근처에 머묾 · 위치 기록 없음. **판정 순서(사망 → 던전을 나감 → 위치 기록 없음 → 거리 이탈 → 다른 몬스터와 싸움 → 근처에 머묾)와 다르다.** 데이터 저장소 README 7장 순서는 판정 순서다                   |
| `readiness.bands[].band` (`by=weapon`) | 맨손 · 나무 · 돌 · 철 · 금 · 다이아 · 네더라이트                                                                                                                                                                                                              |
| `readiness.bands[].band` (`by=level`)  | 1–49 · 50–79 · 80–99 · 100 · 101 이상                                                                                                                                                                                                                         |
| `readiness.bands[].band` (`by=armor`)  | 없음 · 가죽 · 철 · 금 · 다이아 · 네더라이트                                                                                                                                                                                                                   |

- 출처: 데이터 저장소 `dashboard_v3/backend/daily.py`·`facts.py`, `dashboard_v3/frontend/dungeon.js`·`monster.js`(기준 화면의 칸 이름). 칸 이름(한글)은 화면이 가진다. API는 숫자 배열만 준다.

### 경계 경우

| 경우                                                               | 응답                                                                                                                                               |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| 비교 기간이 비었음(기본 B가 데이터 안에 다 있지 않음)              | `/overview/difficulty`: `comparePeriod`·`compare`가 `null`, 칸의 `cmp`·`diff`는 `null`, `low: true`. 다른 카드: `comparePeriod`·`compare`가 `null` |
| 조회 기간이 데이터 첫날 앞으로 넘어감                              | 잘린 기간으로 계산. 프론트는 요청 값이 아니라 응답의 `period`를 보인다. B는 비어 있다(앞에 날짜가 없음)                                            |
| 직접 고른 B가 규칙을 어김(일수 다름, 겹침, A 뒤, 첫날 앞으로 잘림) | `400 잘못된 입력: compareTo, compareDays`                                                                                                          |
| `scope=all`                                                        | `comparePeriod`·`compare`는 `null`(B 쿼리 검사는 함)                                                                                               |
| 던전 카드에 `stage`가 있음                                         | `mapStage`는 무시                                                                                                                                  |
| `peers=grade`                                                      | 요청의 `compareArea`·`compareStage`는 무시하고 응답에는 `meArea`·`meStage`를 넣음                                                                  |
| `to`·`compareTo`가 데이터에 없는 날짜                              | `400`                                                                                                                                              |
| 공유받은 화면 URL의 날짜가 데이터 범위 밖                          | 프론트가 `/catalog`의 날짜 범위로 먼저 맞춘 뒤 부른다                                                                                              |
| 이 몬스터가 나온 적 없는 장소                                      | 값이 0인 응답(`404` 아님)                                                                                                                          |
| 오류                                                               | Nest 기본 본문 `{ statusCode, message, error }`. 프론트는 그 카드에만 오류 표시                                                                    |

### 캐시와 버전

- **`dataVersion`**: `mart.data_version`의 `refreshedAt`, 메타 내용 해시, 계산 버전 상수 `CALC_VERSION`(또는 빌드 커밋)을 합쳐 만든 12자 소문자 hex 해시다(파일 모드는 파일 내용 해시 + 메타 파일 해시 + `CALC_VERSION`, 8장). 뜻 없는 값으로 다룬다. `mart.data_version`의 행 수(`rows`)·최대 시각(`maxStart`)은 내보내지 않는다. 계산 코드나 메타가 바뀌면 집계표가 같아도 버전이 바뀐다.
- **요청마다 스냅샷 하나**: 요청이 시작될 때 `{ aggregator, dataVersion }`을 한 번 잡고, `v` 비교·캐시 키·계산·응답에 모두 이것을 쓴다(도중에 집계표가 교체돼도 섞이지 않게).
- **서버 캐시 키**: **키 = (경로, 경로 매개변수, 계산 함수에 실제로 넘긴 인자 전부, `dataVersion`)**. 응답 값을 바꾸는 인자를 하나라도 빼면 다른 요청의 응답이 나간다. 경로마다 손으로 키를 만들지 말고, 계산 함수 인자 객체 하나를 만들어 그것을 키로도 쓰기를 권장한다. 기본값을 채우고 모르는 쿼리와 `v`는 뺀다. 아래 표에서 "기간" = 잘린 실제 `(from, to)`, "기간*" = `scope=all`이면 빼고 `period`면 넣는다. "B*" = 비교 기간(`scope=all`이거나 비었으면 빈 값). 계산 함수 인자의 `compare`가 이것이다.

| 경로                        | 키에 들어가는 값                                                                                               |
| --------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `/catalog`                  | 없음                                                                                                           |
| `/overview`                 | 기간                                                                                                           |
| `/overview/difficulty`      | 기간, 비교 기간(비었으면 빈 값)                                                                                |
| `/dungeons/{id}/trend`      | 기간, `stage` (`scope` 없음), B*                                                                               |
| `/dungeons/{id}/players`    | `scope`, 기간*, B*                                                                                             |
| `/dungeons/{id}/flow`       | `scope`, 기간*, `stage`, B*                                                                                    |
| `/dungeons/{id}/deaths`     | `scope`, 기간*, `stage`, `mapStage`(`stage`가 없을 때만), B*                                                   |
| `/dungeons/{id}/monsters`   | `scope`, 기간*, `stage`, B*                                                                                    |
| `/monsters/{id}`            | 없음                                                                                                           |
| `/monsters/{id}/outcomes`   | `scope`, **기간(늘 넣음)**, `area`·`stage`, B*                                                                 |
| `/monsters/{id}/comparison` | `scope`, 기간*, `area`·`stage`, `peers`, 비교 장소(`peers=area`일 때만, 생략하면 `meArea`·`meStage`로 채운 값) |
| `/monsters/{id}/readiness`  | `scope`, 기간*, `area`·`stage`, `by`, B*                                                                       |
| `/monsters/{id}/abilities`  | `scope`, 기간*, `area`·`stage`, B*                                                                             |

- **캐시 크기**: 항목 수 상한과 함께 바이트 상한(예: JSON 길이 합 100MB)을 둔다. 화면 응답은 `QueryCacheService`(항목 5,000개 상한만 있음)와 따로 두거나 상한을 낮춰 쓴다. PR에 가장 큰 응답 크기와 계산 시간을 적는다.
- **응답 헤더**: `v`가 현재 `dataVersion`과 같으면 `Cache-Control: private, max-age=31536000, immutable`과 `Vary: x-api-key`를 준다. `public`은 쓰지 않는다. `v`가 다르거나 없으면 `Cache-Control: no-store`를 주고, 응답의 `dataVersion`으로 프론트가 새 버전을 알게 한다. 2xx가 아닌 응답은 늘 `no-store`다. e2e 테스트로 확인한다.
- `Cache-Control`은 힌트일 뿐이다. Next 캐시는 이 헤더에 기대지 않는다(아래 「프론트에서 부르는 법」).
- 집계표를 다시 읽은 뒤 `/admin/cache/clear`는 부르지 않아도 된다. 키에 `dataVersion`이 들어 있어 옛 항목은 다시 쓰이지 않는다.

### 프론트(Next.js)에서 부르는 법

`frontend` 저장소 규칙(`AGENTS.md` 「데이터 가져오기」, `docs/CONVENTION.md` 8장)을 따른다. 화면용 `app/api` route를 만들지 않고, 클라이언트 컴포넌트는 부모 서버 컴포넌트가 읽어 props로 넘긴 데이터만 쓴다.

1. **브라우저는 이 API를 직접 부르지 않는다.** API 키(`x-api-key`)는 `src/server/data` 안에서만 읽는다.
2. **앱 시작**: `src/server/data` 함수가 `GET /catalog`를 부른다(`'use cache'` + `cacheLife({ revalidate: 60 })`). 날짜 선택기·사이드바·검색 목록을 채우고 `dataVersion`을 얻는다.
3. **조작 상태는 화면 URL 쿼리에 둔다**(공유·뒤로 가기). 카드 안 조작은 카드별 이름을 쓴다: `playersScope`, `flowScope`, `deathsScope`, `monstersScope`, `outcomesScope`, `comparisonScope`, `readinessScope`, `abilitiesScope` 등(다른 카드 조작도 같은 식, 예: `readinessBy`). 서버의 data 함수가 이 이름을 API의 `scope`·`by` 등으로 바꿔 넘긴다. 던전이나 몬스터를 바꾸면 카드 조작 쿼리는 지운다.
4. **조작 바꾸기**: 클라이언트 컴포넌트는 `router.replace`로 화면 URL만 바꾼다. 페이지 서버 컴포넌트가 `searchParams`를 한 번 읽고, 카드마다 그 카드에 필요한 값만 인자로 넘겨 `src/server/data`의 카드 함수를 부른다. `searchParams` 객체를 통째로 넘기지 않는다(다른 카드 조작까지 캐시 키에 들어가 상관없는 카드도 다시 부르게 된다).
   - 기간(`to`·`days`) → 그 화면 카드 전부(`/monsters/{monsterId}` 제외)
   - 던전 단계 → `trend`·`flow`·`deaths`·`monsters`(`players`는 아님)
   - 몬스터 장소 → `outcomes`·`comparison`·`readiness`·`abilities`
   - 카드 안 조작(`scope`, `by`, `peers`·비교 장소, 비교 기간) → 그 카드 하나. 지도 단계는 카드 안 조작이 아니다(헤더 던전 단계를 따른다)
5. **카드 함수 캐시**: 카드 함수는 `'use cache'` + `cacheLife` + `cacheTag('screen-data')`를 쓰고, 주소에 `v=<dataVersion>`을 붙인다. 카드마다 `<Suspense>`로 감싸 먼저 끝난 카드부터 보인다. Vercel의 `'use cache'`는 인스턴스마다 따로인 메모리 캐시라 인스턴스가 바뀌면 다시 부른다. 반복 조회가 빠른 것은 백엔드의 `dataVersion` 캐시가 보장한다.
6. **부르기 전 검증**: Next는 백엔드와 같은 zod 스키마로 쿼리를 확인하고, 허용된 값만 넘긴다.
7. **요청 수 제한**: 사용자별 요청 수 제한은 Vercel에서 한다(Firewall의 rate limit 규칙). 백엔드에는 두지 않는다(팀 결정).
8. **갱신 알림(선택)**: 백엔드가 집계표를 교체한 뒤 프론트 webhook `POST /api/revalidate`(비밀 헤더)를 불러 `revalidateTag('screen-data')`를 실행하게 할 수 있다. 없어도 `/catalog`가 60초 안에 새 `dataVersion`을 알려 준다.
9. **던전에서 단계 "전체"로 몬스터 상세에 들어올 때**: 몬스터 장소 쿼리는 `area`만 줄 수 없다(`stage` 필수). 그래서 프론트가 그 던전 안에서 이 몬스터의 교전이 가장 많은 단계를 골라 `area`·`stage`로 넘긴다. 기준 구현 `period.js` 155행(장소가 전체일 때 교전이 가장 많은 장소를 `mePlace`로 고르는 방식)과 같은 규칙이다. 교전 수는 `/monsters/{monsterId}`의 `places[].enc`(전체 날짜, 20회 이상 장소)를 쓴다. 155행은 조회 기간 교전을 쓰므로 기준이 다르다(`확인 필요`: 조회 기간 기준이 필요하면 API에 장소별 기간 교전 수를 더해야 함). 그 던전에 20회 이상 장소가 없으면 "전체"(`area`·`stage` 생략)로 들어간다.

예: 몬스터 상세 `small_zombie`, 숲 3단계, 11/16까지 7일을 열면 아래 5개를 동시에 부른다. "준비 상태" 카드에서 무기 → 레벨로 바꾸면 화면 URL에 `readinessBy=level`이 붙고, 마지막 줄만 `by=level`로 다시 부른다.

```text
GET /monsters/small_zombie?v=…
GET /monsters/small_zombie/outcomes?to=2026-11-16&days=7&area=forest&stage=3&v=…
GET /monsters/small_zombie/comparison?to=2026-11-16&days=7&area=forest&stage=3&peers=grade&v=…
GET /monsters/small_zombie/abilities?to=2026-11-16&days=7&area=forest&stage=3&v=…
GET /monsters/small_zombie/readiness?to=2026-11-16&days=7&area=forest&stage=3&by=weapon&v=…
```

## 6. 작업 순서 (이슈 단위, 각각 PR 하나)

의존 관계: 1번(로더+메타) 뒤에 6번(목록 `/catalog`)을 2번째로 당겨도 좋다(프론트가 앱 시작 때 `/catalog`부터 부른다). 캐시 키(7번)는 3~5번 경로를 만들 때부터 5장 「캐시와 버전」 규칙으로 만든다(나중에 붙이면 인자를 빠뜨리기 쉽다).

1. **집계표 로더**: ClickHouse에서 `mart.daily_*` 9개와 `mart.meta_*` 6개(아래 2번)를 읽어 `DailyTable`로 바꾸고 `RangeAggregator`를 들고 있는 모듈 + `mart.data_version` 감시(60초마다, 바뀌면 새 인스턴스를 만든 뒤 교체). 다시 읽는 동안에도 이전 인스턴스로 응답한다. 지금 구현은 ClickHouse 모드뿐이다. 파일 모드(`DAILY_DIR`)는 보류했다(8장 「DB 없이」).
   - **읽는 표는 `mart.daily_*` 9개와 `mart.meta_*` 6개뿐이다.** `mart.encounters`는 원래 지갑 주소 `actor` 열이 있어 읽지 않는다. 나중에 필요하면 `actor`를 뺀 열 이름을 적어 읽고 `SELECT *`는 쓰지 않는다.
   - `pl`(`cityHash64`, `UInt64`)은 `range-agg`가 32비트 정수로 저장하므로, 로더에서 `Number()`를 거치지 않고 문자열 상태에서 바로 0부터 매긴 작은 번호로 바꿔 넣는다(`Number()`를 거치면 2^53을 넘는 해시가 합쳐지고, 그대로 넣으면 잘려서 사람 수가 틀릴 수 있다). 원래 값은 로더 안에서 바꾼 뒤 버린다. 행이나 `pl`을 로그에 남기지 않는다.
   - ClickHouse JSON 출력은 `Int64`·`UInt64`를 문자열로 준다. `stage`·`layer`·`band` 키와 모든 `n`·`v`·`h` 값을 로더에서 숫자로 바꾼다(`range-agg` 조건은 `===`라 `stage`가 문자열이면 단계 필터가 오류 없이 0을 내고, `h` 건수가 문자열이면 생성자가 오류를 낸다).
   - 집계표 9개와 메타 뷰 6개를 읽기 전과 후에 `data_version`을 확인하고, 그 사이에 바뀌었으면 다시 읽는다.
   - **시작할 때**: 집계표와 메타를 다 읽기 전에는 화면 API와 `/health`가 `503`(`Retry-After` 포함)을 준다. 지금 `/health`는 늘 `ok`인 생존 확인이므로 이 동작을 바꾸는 것이다. 배포 healthcheck(compose, 최대 120초)가 읽기가 끝난 뒤에만 통과한다는 점을 [docs/DEPLOY.md](DEPLOY.md)에 적는다(읽는 시간이 120초 안에 드는지 `확인 필요`).
2. **메타 읽기**: DB 모드에서는 ClickHouse `mart` 안의 refreshable view 6개에서 읽는다(12/05 EC2 반영 완료). 운영 읽기 사용자가 따로 권한 없이 읽는다.

   | 뷰                    | 열                                                            | 대신하는 옛 메타 키          | 행(12/05) |
   | --------------------- | ------------------------------------------------------------- | ---------------------------- | --------- |
   | `mart.meta_days`      | `di`, `day`(`Date`), `label`(`'MM/DD'`)                       | `days`                       | 49        |
   | `mart.meta_abilities` | `ability`, `kind`, `kindKo`, `label`                          | `label`, `kindKo`            | 159       |
   | `mart.meta_monsters`  | `monster`, `ko`, `role`, `tier`                               | `monInfo`                    | 48        |
   | `mart.meta_codex`     | `monster` + 값 16개(모두 Nullable)                            | `codex`                      | 44        |
   | `mart.meta_patches`   | `day`(`Date`), `label`                                        | `events`                     | 4         |
   | `mart.meta_drops`     | `monster`, `kills`, `i`, `itemId`, `name`, `rarity`, `p`, `q` | (`export_web.py`의 `reward`) | 376       |
   - `mart.data_version`이 이 6개에도 `DEPENDS ON`을 걸어 감시 대상은 `data_version` 하나다. 메타를 집계표와 같은 읽기 안(앞뒤 `data_version` 확인 사이)에서 읽는다.
   - **DB 모드에서는 메타 파일이 필요 없다.** 메타 파일(`V3_META_FILE`)은 보류한 파일 모드(8장)에서만 쓸 예정이다.
   - 메타 뷰가 없거나 비어 있으면 다른 읽기 실패와 같다: `503`, 이미 읽은 스냅숏 유지, 로그에는 오류 종류만. **파일로 대신 읽지 않는다.**
   - 메타 내용의 해시를 `dataVersion` 원료에 넣는다(이름·등급 같은 응답 값이 메타에 따라 바뀌므로).
   - `meta_days`는 `di`가 0부터 빈틈없이 이어지고, 날짜가 집계표의 최소~최대 `day`와 똑같아야 한다. 다르면 읽기 실패로 본다.
   - `meta_codex`의 NULL 값은 빼고 쓴다(응답에서는 없는 값이 `null`). 한 몬스터는 모든 값이 NULL이다.
   - 패치는 `mart.meta_patches` 4개(10/14·10/15·10/22·11/17)가 정본이다(`period.py`의 `EVENTS`와 같음, 옛 메타 `events` 3개는 11/17 대개편이 빠져 쓰지 않음). 데이터 범위 안 패치만 오래된 순으로 쓴다.
   - 드롭은 `mart.meta_drops`에서 `i` 순서로 채운다. `p`·`q`가 NULL인 항목 4개는 뺀다. 교전 30회 기준 없이 뷰에 있는 몬스터면 채운다.
   - 기존 `src/types/monsters.ts`는 옛 메인 표 API 모양이라 재사용하지 않고, 새 응답 타입은 `src/types/screen-api.ts`에 둔다.

3. **메인 API (`GET /overview`, `/overview/difficulty`)**: zod 입력 검증 + `period.js`/`period.py`와 같은 값인지 테스트.
4. **던전 상세 카드 5개 (`/dungeons/{dungeonId}/trend|players|flow|deaths|monsters`)**: zod 입력 검증 + 기준 구현 대조 테스트. 계산은 카드가 쓰는 부분만 한다.
5. **몬스터 상세 카드 5개 (`/monsters/{monsterId}`, `/monsters/{monsterId}/outcomes|comparison|readiness|abilities`)**: zod 입력 검증 + 기준 구현 대조 테스트. 계산은 카드가 쓰는 부분만 한다.
6. **목록 API (`GET /catalog`)**: 날짜·패치·던전·몬스터 목록 + 응답 테스트.
7. **캐시**: 5장 「캐시와 버전」대로 응답 캐시(바이트 상한 포함)와 `v` 쿼리에 따른 `Cache-Control`·`Vary`. 헤더는 e2e 테스트로 확인하고, 13개 경로 모두 키에 든 값(5장 표)을 하나씩 바꾸면 응답이 바뀌는지 e2e로 확인한다.
8. **개발 모드 묶기**: `API_KEYS`가 비어 있으면 `main.ts`가 `127.0.0.1`에서만 듣게 한다(키 검사가 꺼진 서버를 다른 기기가 부르지 못하게). [docs/DEPLOY.md](DEPLOY.md) 「VM 전용 override」에 `NODE_ENV`·`API_KEYS`·`PORT`는 override에 절대 넣지 않는다고 적는다.
9. **배포**: `dev` → `main` 릴리스 PR이 머지되면 `main` push로 `.github/workflows/deploy.yml`이 돌아 배포된다(수동 실행도 가능, [docs/DEPLOY.md](DEPLOY.md)). `dev` 머지만으로는 배포되지 않는다. 배포 전에 EC2에 meta 뷰 6개와 `data_version`의 `DEPENDS ON`이 있어야 한다(12/05 반영됨). 없으면 서버가 계속 `503`이고 healthcheck가 통과하지 않는다. 프론트 연동 확인은 `frontend` 저장소에서 한다.

## 7. 테스트

- **단위 테스트 (`pnpm test`)**: DB 없이 돈다. 작은 집계표 표본(fixture)을 만들어 기준 구현(`period.py` 또는 `period.js`)을 같은 입력으로 돌린 결과와 비교한다. 플레이어 번호(`s`)는 가짜 숫자로 만든다.
- **e2e 테스트 (`pnpm test:e2e`)**: DB 없이 돈다. `Cache-Control`·`Vary` 헤더(5장 「캐시와 버전」), 13개 경로별 캐시 키 값 변경 시 응답 변화, 검증 오류 메시지에 받은 값이 없는지, 집계표를 읽기 전 `503`과 `Retry-After`를 확인한다. `/health`가 읽기 전 `503`이 되므로 기존 e2e(`health`·`security`)도 읽기가 끝날 때까지 기다려야 한다. e2e는 집계표 공급자(`DAILY_SOURCE`)를 합성 표본을 주는 가짜(`test/fixtures/daily-raw.ts`의 `FakeDailySource`)로 바꿔 읽기를 기다린 뒤 시험하고, 읽기 실패 경우도 같은 가짜가 오류를 내게 해서 시험한다(`@nestjs/config`가 모듈을 불러올 때 환경 변수를 검사해 테스트 안에서 환경 변수만 바꾸는 방식은 통하지 않는다).
- **DB 테스트 (`pnpm test:db`)**: 실제 ClickHouse(`.env` 필요)에 붙어 로더와 쿼리를 확인한다.
- **정본은 SQL 집계표(`mart`) 결과**: 기준 구현(`period.py`/`period.js`)은 "무엇을 더해 어떤 값을 만드는지"의 기준이고, 숫자의 정본은 EC2 `mart` 집계표로 계산한 값이다. 12/05 대조에서 EC2 VM 결과와 파이썬(`daily.py` 집계표) 결과의 숫자 28,506개 중 81개가 달랐다. 미러와 EC2는 해시가 같다(결정적).

| 다른 곳                        | 파이썬 → SQL               | 원인                                           |
| ------------------------------ | -------------------------- | ---------------------------------------------- |
| 사망 공간 지도(전체 기간) 합계 | +0.49% (191,749 → 192,695) | 이동 기록 1초 다운샘플이 파일 줄 순서에 좌우됨 |
| 활동 흐름(전체 기간)           | 칸마다 ±1~2                | 같은 ms 사건 순서                              |
| 미처치 종료 방식 `n`           | 칸마다 ±1~2                | 같은 ms 사건 순서, 파일 줄 순서                |
| 사망 런(전체 기간)             | 126 → 127                  | 같은 ms 사건 순서                              |
| 7일 기본 화면 값               | 같음                       | —                                              |

- 같은 서버라도 파일 모드(파이썬 집계표)와 DB 모드는 위 칸에서 값이 조금 다를 수 있다. 대조 테스트는 모드마다 그 모드의 집계표로 기준 구현을 돌린 값과 비교한다.
- 실험에서 기준 구현과 917건(메인 41, 던전 168, 몬스터 708)이 같았다. 숫자는 `r4` 한 칸(`1e-4`)까지 차이가 실제로 났다(`range-agg`가 실수 합을 누적합 뺄셈으로 구해 반올림 경계에서 한 칸 다를 수 있음). 대조 테스트는 `1e-4` 차이를 허용한다.

- **파이썬 결과끼리의 검증** (`dashboard_v3/README.md` 4장, `verify.py`, 12/04):

| 대조     | 내용                                                                                  | 결과                        |
| -------- | ------------------------------------------------------------------------------------- | --------------------------- |
| `totals` | 하루 집계표 합계 = 사실표 건수(런 4,060 · 교전 207,766 · 처치 190,745 · 채굴 158,126) | 같음                        |
| `pre`    | 기존 허브의 같은 지표 96개와 대조                                                     | 96/96 같음                  |
| `median` | 분포를 합쳐 구한 중앙값 vs 원래 값 중앙값                                             | 최대 차이 0.05초 (0.1초 칸) |
| `js`     | `period.js` vs `period.py` 107가지 경우                                               | 107/107 같음                |

### 기준 구현과 일부러 다르게 하는 곳

이름만 바꿔 비교하면 맞지 않는 곳이다. 대조 테스트는 기준 구현 결과에 아래 규칙을 먼저 적용한 뒤 이름 대응표로 비교한다.

| 곳                               | 이 API                                                                                                 | 기준 구현                                                                             |
| -------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| `outcomes.summary`               | 늘 조회 기간                                                                                           | `kpi`는 `scope`를 따른다. `scope=all`이면 값이 다르므로 대조에서 `summary`를 건너뛴다 |
| `readiness.bands[].players`      | 5명 미만이면 `null`, `low: true`. 교전 0인 칸도 `null`                                                 | 사람 수를 그대로(빈 칸은 0)                                                           |
| 던전 단계별 막대 `n`·`low`       | 막대마다 그 벡터의 합이 `n`, `low = n < 30`. `runType`은 `c` 4칸 합(= 런 수)을 `n`으로 더한다          | `bar`의 `n`은 벡터 합. `runType`에는 `n`이 없음                                       |
| `overview.trend.events`          | 가로축 안 패치를 넣는다                                                                                | 화면 코드가 패치 전체를 직접 씀                                                       |
| 던전 `trend`·몬스터 `daily` 패치 | `events`는 `mart.meta_patches`에서 가로축 안 패치(지금은 `EVENTS`와 같은 4개, ISO 날짜로 비교)         | `EVENTS` 상수에서 가로축 안 패치(`'MM/DD'` 문자열로 비교)                             |
| `overview.progress`              | 숫자 배열 `kill`·`mine`만 준다(칸 이름은 화면이 가진다, 위 「배열 칸 순서」)                           | `killLabels`·`mineLabels`도 줌                                                        |
| `/catalog`의 `monsters[].places` | API 모양으로 바꿀 수 없는 장소(예: 필드 3단계 `'필드\|3'`)는 목록에서 뺀다(서버 로그에 뺀 개수만 남김) | 장소 키를 그대로 씀                                                                   |
| `/catalog`의 `patches`           | 데이터 날짜 범위 안의 패치만                                                                           | `EVENTS` 전체                                                                         |
| `drops`                          | 교전 수 관계없이, NULL `p`·`q` 제외                                                                    | 교전 30회 이상 몬스터만                                                               |
| `comparison`의 `peers=grade`     | `compareArea`·`compareStage`에 `meArea`·`meStage`를 넣는다                                             | `cmpPlace or mePlace`라 요청 값이 그대로 나옴                                         |
| `comparison`의 못 바꾸는 장소 키 | 원래 키로 비교하고 응답의 장소(`meArea`·`meStage` 등)는 `null`(5장)                                    | `mePlace`·`cmpPlace`에 키를 그대로 씀                                                 |
| 날짜·던전 키                     | ISO 날짜, `dungeonId`                                                                                  | `'MM/DD'`, 한글 이름                                                                  |
| `overview/difficulty`의 `diff`   | A − B 절대 차(`view − cmp`, %p·초)                                                                     | 상대 % `(view − cmp) ÷ cmp × 100`, `cmp`가 0이면 `None`                               |
| 비교 기간 기본값                 | A 바로 앞 같은 일수가 데이터 안에 다 있을 때만, 아니면 빈 B                                            | `prev_window`: 첫날 앞으로 잘린 B도 씀                                                |
| 직접 고른 비교 기간              | 같은 일수, A 앞, 데이터 안만 받는다(아니면 `400`)                                                      | 어떤 끝 날짜·일수든 받음                                                              |

- **이름 대응표**: 대조 테스트는 기준 구현 결과의 이름을 아래처럼 바꾼 뒤 비교한다. `kpi` → `outcomes.summary`, `m78` → `outcomes.daily`, `m910` → `outcomes.duration`, `m11` → `outcomes.unkilledEnd`, `m2` → `comparison`(`mePlace` → `meArea`·`meStage`), `m345` → `readiness`, `m6` → `abilities.rows`, `diff` → `overview/difficulty`(`'던전 전체'` → `all`), `recent` → `dungeons/…/trend`, `polar` → `deaths.map`(`layers`는 층 번호 0·1·2 순서의 배열), `monTable` → `dungeons/…/monsters.rows`, `monInfo`·`codex`·`reward`·`places` → `/monsters/{monsterId}`(`tier` → `grade`, `reward.items` → `drops`). 던전 한글 키는 `dungeonId`로 바꾼다. 쿼리 이름은 `group` → `peers`(`place` → `area`), `dim` → `by`, `cmpPlace` → `compareArea`·`compareStage`, `polarStage` → `mapStage`.
- `totals`의 네 숫자는 서버가 읽은 집계표의 전체 합계와도 같아야 한다(같은 데이터 기준). 다르면 `확인 필요`로 보고한다.

## 8. 로컬 개발

- **개발 DB로**: `.env`의 `CLICKHOUSE_URL` 등에 개발 DB 접속 정보를 채운다([docs/ENV.md](ENV.md) 3절, IP 허용 방식). 읽기 전용 계정만 쓴다.
- **API 키**: `.env`에 `NODE_ENV=development`를 적고 `API_KEYS`를 비워 두면 키 검사가 꺼진다(시작할 때 경고 로그 한 줄). 이때는 `x-api-key` 없이 `curl localhost:<PORT>/overview?...`처럼 부르면 된다. 운영과 같게 확인하려면 `API_KEYS`에 키를 넣고 헤더로 보낸다. `NODE_ENV`를 비워 두면 `API_KEYS` 없이는 서버가 시작하지 않는다([docs/ENV.md](ENV.md) `API_KEYS` 항목).
  - 키 없이 띄운 서버는 이 컴퓨터(`127.0.0.1`)에서만 부를 수 있게 바꾼다(6장 8번). 다른 기기(휴대폰, 팀원 PC, 프론트 개발 서버를 다른 기기에서 띄운 경우)에서 부르려면 `API_KEYS`에 키를 넣어야 한다.
- **DB 없이 (파일 모드, 보류)**: 지금은 만들지 않았다. 서버는 ClickHouse 모드로만 동작하고, DB 없는 테스트는 `DAILY_SOURCE` 공급자를 바꿔 끼운다(7장). 아래는 나중에 만들 때의 설계다. `DAILY_DIR`가 있으면 파일 모드, 없으면 ClickHouse 모드로 동작한다. 데이터 저장소의 `beta_analysis/precompute/run.py --only v3`로 `v3-<표>.json` 9개와 `v3-meta.json`을 만들어 파일로 읽는다(원본 데이터가 있어야 하며 원본·결과 파일은 커밋하지 않는다).
  - 새 설정 키(`src/config/env.schema.ts`, `.env.example`, `docs/ENV.md`에 함께 추가):
    - `DAILY_FILE_PATTERN`: 집계표 파일 이름 틀. 기본 `v3-{name}.json`. 데이터가 `run.json`처럼 접두어가 없으면 `{name}.json`(저장소 규칙상 빈 값은 "기본값 사용"이라 "접두어 없음"을 빈 값으로 나타낼 수 없어 틀로 받는다).
    - `V3_META_FILE`: 메타 파일 이름. 기본 `v3-meta.json`, 늘 `PRECOMPUTED_DIR` 안.
  - 변경 감지: 60초마다 파일 크기·수정 시각을 본다. `dataVersion` 원료는 파일 내용 해시 + 메타 파일 해시 + `CALC_VERSION`.
  - 메타 읽기: `PrecomputedService.read()`로 읽지 않고 로더가 직접 읽는다(`PrecomputedService`는 `CACHE_TTL_MS` 1시간 동안 캐시해서, 집계표를 바꿀 때 메타가 옛 값으로 남을 수 있기 때문). 실제 메타 파일에는 `label`·`kindKo`·`monInfo`·`codex`·`days`·`events`만 있고 `dataFrom`·`dataTo`·`generatedAt`·`tables`는 없을 수 있다.
  - 날짜의 연도: 파일 모드 집계표에는 순번 `di`만 있고 메타 `days`는 연도 없는 `'MM/DD'`다. 메타에 `dataFrom`(`YYYY-MM-DD`)이 있으면 그 연도를 쓰고, 없으면 "끝 날짜가 오늘(`Asia/Seoul`)을 넘지 않는 가장 늦은 연도"로 읽는다. 그 뒤 날짜가 하루씩 빈틈없이 이어지는지 확인하고, 아니면 읽기 실패. 테스트 표본 메타에는 `dataFrom`을 넣어 시계에 기대지 않게 한다(DB 모드는 `meta_days.day`가 `Date`라 이 문제가 없다).
  - 패치: 메타 `events`가 아니라 `period.py` `EVENTS`와 같은 4개를 코드 상수로 둔다. `'MM/DD'`에 연도를 붙이지 않고 집계표 날짜 목록에서 같은 월·일을 찾아 ISO 날짜로 바꾼다(범위 밖 패치는 빠진다).
  - 드롭: 메타 파일에 `reward`(`export_web.py`의 `meta.reward` 모양)가 있으면 쓰고 없으면 `drops: []`. NULL `p`·`q` 제외 규칙은 DB 모드와 같다.

## 9. 하지 말 것

- 원시 `game_events` 테이블을 화면용으로 조회하지 않는다. `mart.encounters`도 읽지 않는다(6장 1번).
- 운영자 계정은 API에서 따로 거르지 않는다. 집계표 단계의 기준을 그대로 따르며, 제외 경로 확인은 데이터 쪽 남은 과제다(`확인 필요`).
- 플레이어 식별자(지갑 주소·플레이어 번호·채팅 원문)를 응답이나 로그에 내보내지 않는다.
- **이탈률·리텐션 지표는 만들지 않는다**(팀 규칙).
- `.env` 값·실데이터 집계표·호스트·IP·비밀 값을 커밋하지 않는다.
- `node`로 직접 실행하는 코드에서는 Node 26(타입만 지우고 실행)에서 안 되는 TypeScript 문법(`enum`, `namespace`, 생성자 매개변수 속성)을 쓰지 않는다. `nest build`(tsc)와 Vitest를 거치는 Nest 코드는 생성자 매개변수 속성(`constructor(private readonly x)`)을 써도 된다([AGENTS.md](../AGENTS.md) 「스택」).

## 10. 참고 문서

| 저장소        | 경로                                                                                                                                                                                                                                                                                           | 내용                                                    |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| 이 저장소     | [src/lib/range-agg/README.md](../src/lib/range-agg/README.md)                                                                                                                                                                                                                                  | 메모리 기간 집계 라이브러리 사용법·제약                 |
| 이 저장소     | [docs/ENV.md](ENV.md), [docs/DEPLOY.md](DEPLOY.md), [docs/CONVENTION.md](CONVENTION.md), [AGENTS.md](../AGENTS.md)                                                                                                                                                                             | 환경 변수·배포·코드 규칙                                |
| data-analysis | [`dashboard_v3/README.md`](https://github.com/ajou-team-5dots/data-analysis/blob/main/dashboard_v3/README.md)                                                                                                                                                                                  | 기간 규칙(3장)·검증(4장)·API 형식(5장)·집계표 형식(6장) |
| data-analysis | [`dashboard_v3/GRAPHS.md`](https://github.com/ajou-team-5dots/data-analysis/blob/main/dashboard_v3/GRAPHS.md)                                                                                                                                                                                  | 화면별 그래프 명세                                      |
| data-analysis | [`dashboard_v3/backend/`](https://github.com/ajou-team-5dots/data-analysis/blob/main/dashboard_v3/backend) `period.py`·`daily.py`·`verify.py`·`export_web.py`, [`dashboard_v3/frontend/period.js`](https://github.com/ajou-team-5dots/data-analysis/blob/main/dashboard_v3/frontend/period.js) | 기준 구현·집계표 생성·검증·몬스터 기본 정보             |
| data-analysis | [`dashboard_v3/clickhouse/README.md`](https://github.com/ajou-team-5dots/data-analysis/blob/main/dashboard_v3/clickhouse/README.md)                                                                                                                                                            | EC2 집계표 SQL(view 53개)·실행·검증·되돌리기            |
| data-analysis | [`beta_analysis/precompute/README.md`](https://github.com/ajou-team-5dots/data-analysis/blob/main/beta_analysis/precompute/README.md)                                                                                                                                                          | 미리 계산 배치 「대시보드 v3」                          |
