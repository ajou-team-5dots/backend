# range-agg

하루 단위 집계표를 메모리에 색인해 두고, 임의의 날짜 범위로 그룹별 합(숫자·칸 목록), 분포 중앙값, 서로 다른 id 수를 빠르게 구하는 순수 TypeScript 라이브러리다. Nest·ClickHouse 등 외부 의존성이 없고, 데이터 읽기(DB·파일)는 호출하는 쪽에서 수행해 표를 넘겨준다.

## 1. 가져오기

지금은 같은 저장소 안의 경로에서 `index.ts` 하나만 가져다 쓴다. 바깥 import가 없어 폴더째 옮기면 별도 패키지로 바로 분리할 수 있다(pnpm workspace 설정 변경 없이 두었다).

```ts
import { RangeAggregator, type DailyTable } from '../../lib/range-agg/index.js';
```

## 2. 입력 형식 (`DailyTable`)

```ts
interface DailyTable {
  name: string;
  keys: string[]; // 첫 열 = 날짜 순번(0..dayCount-1 정수), 나머지는 문자열·정수
  meas: [string, MeasureKind][];
  rows: Cell[][]; // [날짜, 키..., 값...]
}
```

- **측정 종류 (`MeasureKind`)**:
  - `n`: 숫자 합(건수·합계)
  - `v`: 같은 길이의 숫자 목록, 칸별 합
  - `h`: 값 분포, 평탄 배열 `[값, 건수, 값, 건수, ...]`(값은 `0..1,000,000` 정수, 건수는 유한한 `0` 이상 수. 벗어나면 생성자 오류; `HIST_VALUE_MIN`·`HIST_VALUE_MAX`로 공개)
  - `s`: id 목록, 서로 다른 개수만 셈
- **규칙**: 날짜·키 조합당 최대 한 행만 허용한다(중복 행이 있거나 날짜가 `0..dayCount-1` 밖이면 생성자가 오류를 던진다). 행 순서는 상관없다.

## 3. 사용법

```ts
const agg = new RangeAggregator(dayCount, tables);
const groups = agg.agg({ table, days: { lo, hi }, where, by, sums, distinct, having, ordered });
```

### 주요 API

| 메서드 / 타입                           | 설명                                                                                                                                                   |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `new RangeAggregator(dayCount, tables)` | 표 목록을 색인해 인스턴스를 만든다                                                                                                                     |
| `agg.agg(spec)` → `Group[]`             | `days`(`lo`..`hi`, 양끝 포함, `undefined`면 빈 결과) 범위로 집계한다                                                                                   |
| `spec.where`                            | 키 열 필터(`eq`, `ne`, `in`, `notIn`, `notPrefix`). 날짜 열은 제외                                                                                     |
| `spec.by`                               | 그룹 열 목록. 날짜 열 이름을 넣으면 하루씩 그룹, `[]`면 전체 1그룹                                                                                     |
| `spec.sums` / `spec.distinct`           | 합산할 `n`·`v` 측정 목록 / 중복 제거할 `s` 측정 목록                                                                                                   |
| `spec.having`                           | `{ min, orKey? }`: 지정한 합이 최소값 이상이거나 `orKey`가 맞는 그룹만 유지                                                                            |
| `spec.ordered`                          | `(날짜, 키...)` 오름차순 표를 위에서부터 훑을 때 처음 만나는 순서로 그룹 정렬                                                                          |
| `group.key(col)`                        | 그룹의 키 값                                                                                                                                           |
| `group.n(m)` / `group.v(m)`             | `n` 합 / `v` 칸별 합(행이 없으면 `[]`)                                                                                                                 |
| `group.hist(...ms)` → `Hist`            | 하나 이상의 `h` 측정을 합친 분포. `median(scale?)`(가운데 값, 짝수면 가운데 두 값 평균을 `scale`로 나눔, **반올림 안 함**, 비면 `null`)·`total()` 제공 |
| `group.distinct(m)`                     | `s` 측정의 서로 다른 id 수                                                                                                                             |
| `agg.keyValues(table, col)`             | 특정 열의 고유 키 값 목록                                                                                                                              |
| `agg.hasSeries(table, match)`           | 조건에 맞는 series 존재 여부                                                                                                                           |
| `agg.stats()`                           | 색인된 표·행·series 수와 typed array 바이트 수(`IndexStats`)                                                                                           |

## 4. 예제

```ts
import { RangeAggregator, type DailyTable } from './index.js';

const visits: DailyTable = {
  name: 'visits',
  keys: ['day', 'shop'],
  meas: [
    ['count', 'n'],
    ['waits', 'h'],
  ],
  rows: [
    [0, 'north', 3, [10, 2, 20, 1]],
    [1, 'north', 2, [20, 1, 30, 1]],
    [2, 'south', 4, [15, 2, 25, 2]],
  ],
};

const agg = new RangeAggregator(3, [visits]);
const groups = agg.agg({
  table: 'visits',
  days: { lo: 0, hi: 2 },
  by: ['shop'],
  sums: ['count'],
  ordered: true,
});

for (const g of groups) {
  console.log(g.key('shop'), g.n('count'), g.hist('waits').median());
}
// north 5 20
// south 4 20
```

## 5. 원리

- 날짜만 다른 행을 하나의 **series**로 묶어 색인한다.
- `n`·`v`는 날짜 누적합(prefix sum)으로 저장해 어떤 날짜 범위든 series당 뺄셈 한 번으로 구한다.
- `h`는 series별 값 사전과 날짜별 항목으로 저장해 범위 안 항목만 typed array에 더한다(Map 생성·정렬 없음).
- `s`는 `distinct()`를 부를 때만 합집합을 계산한다.

## 6. 성능

하루 단위 집계표 9개(43,188행 → series 3,689개, 원본 JSON 4.6MB) 기준:

- **색인 생성**: 89ms(Mac, Node 26), typed array 약 16.4MB + 힙 약 12.4MiB
- **가장 무거운 단일 호출**(49일 × 약 200그룹 + 중앙값 2개): 0.53ms(Mac 단독 측정)
- **컨테이너 실측**(2코어·2GB, 2,878요청): 화면당 더하기(`agg`) p50 0.13ms · p95 0.27ms · 최대 1.7ms, 응답 p50 0.59ms(같은 표를 ClickHouse SQL로 더하면 응답 p50 13.4ms, 약 20배 차이)
- 실험 기록: `feat/v3-bench` 브랜치(dev에 합치지 않은 실험 브랜치)

## 7. 제약

- 범위는 날짜 순번(하루 단위)만 지원하며 시각 범위는 지원하지 않는다.
- 증분 갱신은 없다. 데이터가 바뀌면 새 `RangeAggregator` 인스턴스를 만들어야 한다.
- 메모리 사용량은 표 크기와 `h` 항목 수에 비례한다. 여러 series 분포를 합칠 때 값 범위만큼 버퍼를 잡고 `Int32`로 저장하므로 `h` 값은 `0..1,000,000` 정수·건수는 유한한 `0` 이상 수로 제한한다(상한 기준 합치기 1회 약 8MB).
- 중앙값 반올림·비율 계산 같은 화면 규칙은 라이브러리 밖 호출 쪽에서 처리한다.

## 8. 검증

- `aggregator.spec.ts`에서 무작위 합성 표로 모든 옵션(`where`, `by`, `sums`, `hist`, `distinct`, `having`, `ordered`)을 행 하나씩 더하는 단순 구현과 대조하며, 분포 값·건수 경계 검사도 함께 확인한다.
- 실제 화면 계산과의 대조는 실험 기록(`feat/v3-bench`)에 남아 있다.
