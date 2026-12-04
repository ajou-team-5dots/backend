# 화면 API 개발 지시서

> 작성 2026-12-05 · 고침 2026-12-05(API 경로를 RESTful 이름으로 정리, 참고 자료를 GitHub에 올라간 것만으로 정리, 기간 합은 `range-agg`로 한다는 점과 함수 대응표 추가, API를 카드 단위로 나누고 필드 이름·캐시·프론트 호출 흐름 추가)

이 문서의 근거는 GitHub에 올라간 것만 씁니다. 이 저장소(`dev`)와 데이터 저장소 [`ajou-team-5dots/data-analysis`](https://github.com/ajou-team-5dots/data-analysis)(비공개, 팀원만 열람, `main`)의 `dashboard_v3/`입니다.

## 1. 한 줄 요약

화면 3개(메인·던전 상세·몬스터 상세)의 카드 단위 API와 목록 API(`/catalog`)를 만든다. 하루 단위 집계표 9개를 서버 시작 때 메모리에 올려 `src/lib/range-agg`로 기간 합을 내고, 화면 값 계산은 데이터 저장소의 검증된 기준 구현을 그대로 옮긴다.

## 2. 전체 흐름

- **호출 경로**: Next.js(Vercel) → NestJS(이 저장소, EC2 Docker) → ClickHouse(EC2 DB, 사설망). 화면은 이 백엔드만 부르며, 모든 화면 API는 `src/security/api-key.guard.ts`의 API 키 인증(`x-api-key`)으로 보호한다.
- **집계표 출처**: EC2 ClickHouse의 `mart.daily_*` 표 9개. 매일 KST 04:00에 원본에서 다시 만들어지고, 모두 끝나면 `mart.data_version`의 갱신 시각이 바뀐다. 서버는 이 값을 주기적으로 확인해 바뀌면 9개를 다시 읽어 새 `RangeAggregator`로 교체한다(`range-agg`에는 증분 갱신이 없다).
  - 이 표들을 만드는 SQL(refreshable view 53개)과 운영 방법은 데이터 저장소 [`dashboard_v3/clickhouse/`](https://github.com/ajou-team-5dots/data-analysis/tree/main/dashboard_v3/clickhouse)에 있다. 값 형태: `day`는 교전 시작 KST 날짜(`Date`), `v`는 `Array(UInt64)`, `h`는 `Map(Int32, UInt64)`, `s`는 `Array(UInt64)`(해시 모음).
- **원시 테이블 금지**: 원시 `game_events` 테이블은 화면용으로 조회하지 않는다(팀 규칙).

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
- 메타(날짜 목록·몬스터 정보·기술 이름·패치)는 집계표에 없다. 데이터 저장소의 미리 계산 배치(`beta_analysis/precompute/run.py --only v3`)가 집계표와 함께 `v3-meta.json`(`days`, `monInfo`, `label`, `kindKo`, `events`, `generatedAt`, `dataFrom`, `dataTo`, `tables`)을 만든다. 서버가 이걸 어디서 읽을지는 6장 2번에서 정한다.

## 4. 기준 구현 (이걸 옮긴다)

**기간 합(집계)은 이 저장소의 `src/lib/range-agg`로 한다.** 기준 구현에서 옮기는 것은 "무엇을 더해 어떤 값으로 만드는지"(화면 함수)뿐이다. 새로 식을 짜지 않는다.

- **계산 기준**: [`dashboard_v3/backend/period.py`](https://github.com/ajou-team-5dots/data-analysis/blob/main/dashboard_v3/backend/period.py)의 `home`·`dungeon`·`monster` 함수 3개. 입출력 형식은 `dashboard_v3/README.md` 5장.
- **옮기지 않는 부분(=`range-agg`가 대신함)**: `period.py`의 집계 도우미 `agg`·`one`·`add`·`zero`·`median`은 다시 만들지 않는다.

  - **`agg(t, dis, where, by)` / `one(t, dis, where)`** → `agg.agg({ table, days: { lo, hi }, where, by, sums, distinct })`. 더할 `n`·`v` 값은 `sums`에 모두 적는다(빠뜨리면 오류 없이 `0`·`[]`가 나온다). `one`은 `by: []`이고, 맞는 행이 없으면 묶음이 하나도 없으므로 `agg.agg(...)[0] ?? EMPTY_GROUP`으로 받는다.
  - **날짜 순번 목록 `dis`** → `days: { lo: dis[0], hi: dis[dis.length - 1] }`. `window`·`padded7`·`prev_window`·`scope=all`이 만드는 날짜는 늘 연속 구간이다. `prev_window`가 빈 목록이면(조회 기간 앞에 날짜가 없음) `days: undefined`로 넘기고 `EMPTY_GROUP`을 쓴다.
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

| 항목      | 규칙                                                                                                                  |
| --------- | --------------------------------------------------------------------------------------------------------------------- |
| 건수      | 기간 합 ÷ 기간 일수 (일평균)                                                                                          |
| 비율      | 기간 합 ÷ 기간 합 (날마다 비율의 평균이 아님)                                                                         |
| 중앙값    | 기간의 값 분포(`h`)를 합친 뒤 중앙값(`period.py`의 `median`, 소수 넷째 자리 반올림)                                   |
| 표본 표시 | 교전 30회 미만 칸은 흐리게(`low: true`)                                                                               |
| 패치 날짜 | 날짜 축 점선 표시용. README 3장·`GRAPHS.md`에 11/17 대개편이 있으나 `v3-meta.json` `events`에 들어 있는지 `확인 필요` |

## 5. 만들 API (RESTful 경로, 카드 단위)

**원칙: 카드 하나 = 호출 하나.** 화면 카드마다 따로 바꾸는 조작(계산 범위 `scope`, 준비 상태 축 `by`, 비교 집단 `peers`, 지도 단계 `mapStage`, 비교 기간)이 있다. 화면 전체를 한 응답으로 주면 토글 하나에 모든 카드를 다시 계산·전송하므로, 카드가 실제로 쓰는 쿼리만 받는 경로로 나눈다. 화면을 열 때는 그 화면의 카드들을 동시에 부르고, 카드 안 조작을 바꾸면 그 카드만 다시 부른다.

- 경로는 자원 이름(명사)으로 짓고 동사를 넣지 않는다. 접두어 없이 둔다. 모두 `GET`(읽기 전용)이다.
- 응답 필드 이름은 뜻이 드러나게 짓는다. 기준 구현의 그래프 번호(`m78`, `m345` 등)는 쓰지 않고, 대조 테스트에서 이름 대응표(7장)로 바꿔 비교한다.
- 모든 응답에 `dataVersion`(집계표 갱신 시각)과 `period`(`{ from, to, days }`)를 넣는다. `scope`를 받는 경로는 `scope`도 넣는다.

| 경로                                   | 화면 · 카드                          | 쿼리 (공통 `to`·`days` 외)                                           | 기준 구현                                             |
| -------------------------------------- | ------------------------------------ | -------------------------------------------------------------------- | ----------------------------------------------------- |
| `GET /catalog`                         | 앱 시작 (날짜·던전·몬스터 목록)      | 없음 (`to`·`days`도 없음)                                            | `v3-meta.json`, `KINDS`                               |
| `GET /overview`                        | 메인: 추이 · 진행 현황 · 플레이 양상 | 없음                                                                 | `home()`의 `trend`·`progress`·`play`                  |
| `GET /overview/difficulty`             | 메인: 특정 기간과 달라진 난이도      | `compareTo?`, `compareDays?`                                         | `home()`의 `diff`                                     |
| `GET /dungeons/{dungeonId}/trend`      | 던전: 최근 변화                      | `stage?`                                                             | `dungeon()`의 `recent`                                |
| `GET /dungeons/{dungeonId}/players`    | 던전: 입장한 플레이어                | `scope?`                                                             | `level`, `armor`                                      |
| `GET /dungeons/{dungeonId}/flow`       | 던전: 활동과 전투 흐름               | `scope?`, `stage?`                                                   | `runType`, `encPerRun`, `sankey`, `toFirst`, `toNext` |
| `GET /dungeons/{dungeonId}/deaths`     | 던전: 사망이 집중된 조건과 공간      | `scope?`, `stage?`, `mapStage?`                                      | `deathRuns`, `polar`                                  |
| `GET /dungeons/{dungeonId}/monsters`   | 던전: 몬스터별 점검                  | `scope?`, `stage?`                                                   | `monTable`                                            |
| `GET /monsters/{monsterId}/outcomes`   | 몬스터: 전투 결과와 최근 변화        | `scope?`, `area?`·`stage?`                                           | `monster()`의 `kpi`, `m78`, `m910`, `m11`             |
| `GET /monsters/{monsterId}/comparison` | 몬스터: 다른 몬스터와의 차이         | `scope?`, `area?`·`stage?`, `peers?`, `compareArea?`·`compareStage?` | `m2`                                                  |
| `GET /monsters/{monsterId}/readiness`  | 몬스터: 준비 상태와 전투 결과        | `scope?`, `area?`·`stage?`, `by?`                                    | `m345`                                                |
| `GET /monsters/{monsterId}/abilities`  | 몬스터: 공격 패턴별 부담             | `scope?`, `area?`·`stage?`                                           | `m6`                                                  |

- 던전 `players`·`flow`의 단계별 막대(`level`, `armor`, `runType`, `encPerRun`, `toFirst`, `toNext`)와 `deathRuns`는 늘 전체 단계 줄(`stage 0`)과 2~5단계 줄을 모두 준다. 고른 단계 강조는 프론트가 한다. `stage`가 바꾸는 것은 `trend`, `sankey`, `polar`, `monTable`뿐이다.
- 몬스터 `outcomes`의 일별 추이(`daily`)는 `scope`와 상관없이 조회 기간을 7일 이상으로 채운 구간(`padded7`)이다.

### 식별자

- `dungeonId`: `forest`(숲) · `mountain`(바위산) · `mine`(광산) · `nether`(네더). 기준 구현은 한글 이름(`'숲'` 등)을 키로 쓰므로 서버 안에서 바꿔 넘긴다. 필드는 `field`(필드)로, 몬스터 장소에만 쓴다.
- `monsterId`: 데이터의 몬스터 id 그대로(`^[a-z0-9_]{1,64}$`, 예: `small_zombie`).
- 없는 `dungeonId`·`monsterId`는 `404`, 형식이 틀린 입력은 `400`, API 키가 없거나 틀리면 `401`, 집계표를 아직 못 읽었으면 `503`.

### 공통 쿼리

| 쿼리    | 필수 | 형식                    | 기준 구현 이름 | 설명                                                                |
| ------- | ---- | ----------------------- | -------------- | ------------------------------------------------------------------- |
| `to`    | 필수 | `YYYY-MM-DD`            | `end`          | 조회 기간 끝 날짜. 데이터에 없는 날짜면 `400`                       |
| `days`  | 필수 | 정수 1~400              | `n`            | 조회 일수. 첫날 앞은 잘린다                                         |
| `scope` | 선택 | `period`(기본) \| `all` | `view`\|`all`  | 이 카드를 조회 기간으로 계산할지 전체 날짜로 계산할지               |
| `v`     | 선택 | `dataVersion` 값        | 없음           | 프론트가 아는 집계표 버전. 캐시용(아래 「캐시」). 값 계산에는 안 씀 |

몬스터 장소 쿼리: `area`(`field` \| `dungeonId`)와 `stage`(정수) = 기준 구현 `place`(`'숲|3'`). 둘 다 생략하면 전체(`'전체'`), `area`를 주면 `stage`도 필수.

기준 구현의 날짜는 `'MM/DD'`이다. API는 연도가 있는 ISO 날짜(`YYYY-MM-DD`)를 받고 돌려주며, 서버 안에서만 바꾼다(URL에 `/`가 들어가지 않게).

### 경로별 쿼리·응답

**`GET /catalog`**: `{ dataVersion, dates: { from, to, list: ['YYYY-MM-DD', …] }, patches: [{ date, label }], dungeons: [{ id, name, stages: [2, 3, 4, 5] }], monsters: [{ id, name, role, grade, places: [{ area, stage }] }] }`. 날짜 목록은 집계표의 최소~최대 `day`, 던전 1단계는 던전 구분이 안 돼 뺀다. 몬스터 정보 출처는 6장 2번에서 정한다(`확인 필요`).

**`GET /overview`**: `{ trend, progress, play }`

- `trend`(던전별 전투 추이): `{ days[], kinds: { [던전]: { enc[], runs[], death[], deathN[[사망, 교전]] } } }`
- `progress`(처치·채집 진행 현황): `{ days[], kill[날][6], mine[날][4], killLabels, mineLabels }`
- `play`(던전별 플레이 양상): `{ kinds: { [던전]: { pct[3], n[4], classifiedPerDay, shortPerDay } } }`

**`GET /overview/difficulty`**: 쿼리 `compareTo?`, `compareDays?`(기준 구현 `cmpEnd`·`cmpN`. 둘 다 있거나 둘 다 없어야 하고, 없으면 조회 기간 바로 앞 같은 길이). 응답 `{ compare: { from, to, days }, rows: [{ scope, cells: { death|kill|ttk|hp: { view, cmp, nView, nCmp, diff, low } } }] }` (`scope` = 던전 전체 + 4개 던전).

**던전 카드** (`stage?` = `2`~`5`, 생략하면 전체 단계 = 기준 구현 `stage=0`):

- `trend`: `{ days[], viewFrom, enc[], runs[], death[], deathN[[사망, 교전]], events[] }`
- `players`: `{ level, armor }`, 줄마다 `{ stage, pct[], nPerDay, n }` (`stage 0` = 전체)
- `flow`: `{ runType, encPerRun, sankey, toFirst, toNext }`. `runType` 줄마다 `{ stage, pct[3], nPerDay, shortPerDay }`, `encPerRun`은 1–5 · 6–20 · 21–50 · 51회 이상 비율, `sankey`는 `{ entry, pre[3], post[4], links, perDay, foughtShare }`, `toFirst`·`toNext`는 시간 구간 비율
- `deaths`: `{ deathRuns: [{ stage, rate, died, n }], map: { stage, layers: { 0|1|2: 60칸 }, totals, outer } }` (기준 구현 `polar`, 고리 5 × 방향 12). `mapStage?`는 `stage`를 생략했을 때 지도에 보일 단계(기준 구현 `polarStage`)
- `monsters`: `{ rows: [{ monster, encPerDay, death100, ttk, hp, level, low }] }`

**몬스터 카드**:

- `outcomes`: `{ summary, daily, duration, unkilledEnd }`
  - `summary`(기준 구현 `kpi`, 핵심 숫자): 일평균 교전 · 100교전당 사망 · 처치율과 각 합
  - `daily`(`m78`, 교전 수와 플레이어 사망 비율): `{ days[], viewFrom, day: [{ enc, deaths, kills, death }], events }`
  - `duration`(`m910`, 처치 여부별 교전 지속 시간): `killed`·`unkilled` 각각 `{ n, share, median, pct[9] }`
  - `unkilledEnd`(`m11`, 처치하지 못한 교전은 어떻게 끝났나?): `{ n[6], pct[6] }`
- `comparison`(`m2`): `{ peers, compareArea, compareStage, units, me, metrics: { encPerDay|death100|killRate|ttk|level: { min, max, mean, me, vsMean } } }`. 쿼리 `peers` = `grade`(기본, 같은 등급) \| `area`(같은 장소) = 기준 구현 `group`, `compareArea`·`compareStage` = `cmpPlace`
- `readiness`(`m345`): `{ by, bands: [{ band, enc, encPerDay, players, death100, killRate, dur, low }], overall }`. 쿼리 `by` = `weapon`(기본) \| `level` \| `armor` = 기준 구현 `dim`(`wi`·`lb`·`at`)
- `abilities`(`m6`): `{ rows: [{ ability, name, kind, use, useShare, dmgShare, hitRate, pct, pct1, hit, multiShare, evPerHit, bench: { n, same, hitRate, pct } }] }`

응답 안의 날짜도 `YYYY-MM-DD`로 바꿔 내보낸다.

### 캐시

- 응답은 `dataVersion`이 같으면 바뀌지 않는다(집계표는 하루 한 번 KST 04:00에 바뀐다).
- 서버: `(경로, 쿼리, dataVersion)` 키로 응답을 메모리에 캐시한다(6장 7번).
- `v`가 현재 `dataVersion`과 같으면 `Cache-Control: public, max-age=31536000, immutable`을 준다. 다르거나 없으면 `Cache-Control: no-store`를 주고, 응답의 `dataVersion`으로 프론트가 새 버전을 알게 한다(옛 `v` 주소에 새 값이 오래 남지 않게).

### 프론트(Next.js)에서 부르는 법

1. **브라우저는 이 API를 직접 부르지 않는다.** API 키(`x-api-key`)가 필요하므로 Next 서버(서버 컴포넌트·route handler)가 부르고, 브라우저에는 결과만 넘긴다.
2. **앱 시작**: `GET /catalog` 한 번. 날짜 선택기·사이드바·검색 목록을 채우고 `dataVersion`을 얻는다. Next에서 몇 분 단위로 캐시한다.
3. **화면 열기**: 그 화면의 카드 경로를 동시에 부른다(메인 2개, 던전 5개, 몬스터 4개). 카드마다 `<Suspense>`로 감싸 먼저 끝난 카드부터 보인다.
4. **조작 바꾸기**:
   - 화면 공통 조작(기간 `to`·`days`, 던전 단계, 몬스터 장소) → 그 화면 카드 전부를 다시 부른다.
   - 카드 안 조작(`scope`, `by`, `peers`·비교 장소, `mapStage`, 비교 기간) → 그 카드 하나만 다시 부른다.
5. **캐시**: 카드 주소에 `v=<dataVersion>`을 붙여 부르고 Next 데이터 캐시(`'use cache'`, frontend 저장소는 `cacheComponents` 켜져 있음)에 맡긴다. 같은 조건을 다시 열면 백엔드를 부르지 않고, 다음 날 갱신되면 `v`가 바뀌어 새로 받는다.
6. **조작 상태는 화면 URL 쿼리에 둔다**(공유·뒤로 가기). 쿼리 이름을 이 API와 같게 두면 그대로 넘기면 된다.

예: 몬스터 상세 `small_zombie`, 숲 3단계, 11/16까지 7일을 열면 아래 4개를 동시에 부르고, "준비 상태" 카드에서 무기 → 레벨로 바꾸면 마지막 줄만 `by=level`로 다시 부른다.

```text
GET /monsters/small_zombie/outcomes?to=2026-11-16&days=7&area=forest&stage=3&v=…
GET /monsters/small_zombie/comparison?to=2026-11-16&days=7&area=forest&stage=3&peers=grade&v=…
GET /monsters/small_zombie/abilities?to=2026-11-16&days=7&area=forest&stage=3&v=…
GET /monsters/small_zombie/readiness?to=2026-11-16&days=7&area=forest&stage=3&by=weapon&v=…
```

## 6. 작업 순서 (이슈 단위, 각각 PR 하나)

1. **집계표 로더**: ClickHouse에서 `mart.daily_*` 9개를 읽어 `DailyTable`로 바꾸고 `RangeAggregator`를 들고 있는 모듈 + `mart.data_version` 감시(바뀌면 새 인스턴스를 만든 뒤 교체). 다시 읽는 동안에도 이전 인스턴스로 응답한다.
   - `pl`(`cityHash64`, `UInt64`)은 `range-agg`가 32비트 정수로 저장하므로, 로더에서 0부터 매긴 작은 번호로 바꿔 넣는다(그대로 넣으면 잘려서 사람 수가 틀릴 수 있다).
   - ClickHouse JSON 출력은 `UInt64`를 문자열로 줄 수 있다. `h` 건수가 문자열이면 `range-agg` 생성자가 오류를 내므로 로더에서 숫자로 바꾼다.
2. **메타 출처 정하기 (`확인 필요`)**: `v3-meta.json`을 미리 계산 폴더(`PrecomputedService`, `data/precomputed/`)로 받을지, ClickHouse에 표로 둘지 정한다. 기존 `src/types/monsters.ts` 재사용 여부도 확인한다.
3. **메인 API (`GET /overview`, `/overview/difficulty`)**: zod 입력 검증 + `period.js`/`period.py`와 같은 값인지 테스트.
4. **던전 상세 카드 5개 (`/dungeons/{dungeonId}/trend|players|flow|deaths|monsters`)**: zod 입력 검증 + 기준 구현 대조 테스트. 계산은 카드가 쓰는 부분만 한다.
5. **몬스터 상세 카드 4개 (`/monsters/{monsterId}/outcomes|comparison|readiness|abilities`)**: zod 입력 검증 + 기준 구현 대조 테스트. 계산은 카드가 쓰는 부분만 한다.
6. **목록 API (`GET /catalog`)**: 날짜·패치·던전·몬스터 목록 + 응답 테스트.
7. **캐시**: `(경로, 쿼리, dataVersion)` 키로 응답 캐시(`src/cache/query-cache.service.ts` 재사용) + `v` 쿼리에 따른 `Cache-Control`(5장 「캐시」).
8. **배포**: `dev`에 머지하면 자동 배포([docs/DEPLOY.md](DEPLOY.md)). 프론트 연동 확인은 `frontend` 저장소에서 한다.

## 7. 테스트

- **단위 테스트 (`pnpm test`)**: DB 없이 돈다. 작은 집계표 표본(fixture)을 만들어 기준 구현(`period.py` 또는 `period.js`)을 같은 입력으로 돌린 결과와 비교한다. 플레이어 번호(`s`)는 가짜 숫자로 만든다.
- **DB 테스트 (`pnpm test:db`)**: 실제 ClickHouse(`.env` 필요)에 붙어 로더와 쿼리를 확인한다.
- **기준 구현 쪽 검증** (`dashboard_v3/README.md` 4장, `verify.py`, 12/04):

| 대조     | 내용                                                                                  | 결과                        |
| -------- | ------------------------------------------------------------------------------------- | --------------------------- |
| `totals` | 하루 집계표 합계 = 사실표 건수(런 4,060 · 교전 207,766 · 처치 190,745 · 채굴 158,126) | 같음                        |
| `pre`    | 기존 허브의 같은 지표 96개와 대조                                                     | 96/96 같음                  |
| `median` | 분포를 합쳐 구한 중앙값 vs 원래 값 중앙값                                             | 최대 차이 0.05초 (0.1초 칸) |
| `js`     | `period.js` vs `period.py` 107가지 경우                                               | 107/107 같음                |

- **이름 대응표**: 대조 테스트는 기준 구현 결과의 이름을 아래처럼 바꾼 뒤 비교한다. `kpi` → `outcomes.summary`, `m78` → `outcomes.daily`, `m910` → `outcomes.duration`, `m11` → `outcomes.unkilledEnd`, `m2` → `comparison`, `m345` → `readiness`, `m6` → `abilities.rows`, `diff` → `overview/difficulty`, `recent` → `dungeons/…/trend`, `polar` → `deaths.map`, `monTable` → `dungeons/…/monsters.rows`. 쿼리 이름은 `group` → `peers`, `dim` → `by`, `cmpPlace` → `compareArea`·`compareStage`, `polarStage` → `mapStage`.
- `totals`의 네 숫자는 서버가 읽은 집계표의 전체 합계와도 같아야 한다(같은 데이터 기준). 다르면 `확인 필요`로 보고한다.

## 8. 로컬 개발

- **개발 DB로**: `.env`의 `CLICKHOUSE_URL` 등에 개발 DB 접속 정보를 채운다([docs/ENV.md](ENV.md) 3절, IP 허용 방식). 읽기 전용 계정만 쓴다.
- **API 키**: `.env`에 `NODE_ENV=development`를 적고 `API_KEYS`를 비워 두면 키 검사가 꺼진다(시작할 때 경고 로그 한 줄). 이때는 `x-api-key` 없이 `curl localhost:<PORT>/overview?...`처럼 부르면 된다. 운영과 같게 확인하려면 `API_KEYS`에 키를 넣고 헤더로 보낸다. `NODE_ENV`를 비워 두면 `API_KEYS` 없이는 서버가 시작하지 않는다([docs/ENV.md](ENV.md) `API_KEYS` 항목).
- **DB 없이**: 데이터 저장소의 `beta_analysis/precompute/run.py --only v3`로 `v3-<표>.json` 9개와 `v3-meta.json`을 만들어 파일로 읽는다(원본 데이터가 있어야 하며 원본·결과 파일은 커밋하지 않는다).

## 9. 하지 말 것

- 원시 `game_events` 테이블을 화면용으로 조회하지 않는다.
- 운영자 계정은 API에서 따로 거르지 않는다. 집계표 단계의 기준을 그대로 따르며, 제외 경로 확인은 데이터 쪽 남은 과제다(`확인 필요`).
- 플레이어 식별자(지갑 주소·플레이어 번호·채팅 원문)를 응답이나 로그에 내보내지 않는다.
- **이탈률·리텐션 지표는 만들지 않는다**(팀 규칙).
- `.env` 값·실데이터 집계표·호스트·IP·비밀 값을 커밋하지 않는다.
- Node 26(타입만 지우고 실행)에서 안 되는 TypeScript 문법(`enum`, `namespace`, 생성자 매개변수 속성)을 쓰지 않는다.

## 10. 참고 문서

| 저장소        | 경로                                                                                                                                                                                                                                                                           | 내용                                                    |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------- |
| 이 저장소     | [src/lib/range-agg/README.md](../src/lib/range-agg/README.md)                                                                                                                                                                                                                  | 메모리 기간 집계 라이브러리 사용법·제약                 |
| 이 저장소     | [docs/ENV.md](ENV.md), [docs/DEPLOY.md](DEPLOY.md), [docs/CONVENTION.md](CONVENTION.md), [AGENTS.md](../AGENTS.md)                                                                                                                                                             | 환경 변수·배포·코드 규칙                                |
| data-analysis | [`dashboard_v3/README.md`](https://github.com/ajou-team-5dots/data-analysis/blob/main/dashboard_v3/README.md)                                                                                                                                                                  | 기간 규칙(3장)·검증(4장)·API 형식(5장)·집계표 형식(6장) |
| data-analysis | [`dashboard_v3/GRAPHS.md`](https://github.com/ajou-team-5dots/data-analysis/blob/main/dashboard_v3/GRAPHS.md)                                                                                                                                                                  | 화면별 그래프 명세                                      |
| data-analysis | [`dashboard_v3/backend/`](https://github.com/ajou-team-5dots/data-analysis/blob/main/dashboard_v3/backend) `period.py`·`daily.py`·`verify.py`, [`dashboard_v3/frontend/period.js`](https://github.com/ajou-team-5dots/data-analysis/blob/main/dashboard_v3/frontend/period.js) | 기준 구현·집계표 생성·검증                              |
| data-analysis | [`dashboard_v3/clickhouse/README.md`](https://github.com/ajou-team-5dots/data-analysis/blob/main/dashboard_v3/clickhouse/README.md)                                                                                                                                            | EC2 집계표 SQL(view 53개)·실행·검증·되돌리기            |
| data-analysis | [`beta_analysis/precompute/README.md`](https://github.com/ajou-team-5dots/data-analysis/blob/main/beta_analysis/precompute/README.md)                                                                                                                                          | 미리 계산 배치 「대시보드 v3」                          |
