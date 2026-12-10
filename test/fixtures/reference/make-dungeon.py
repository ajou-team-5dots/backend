# Reference values for the dungeon screen API (GET /dungeons/{dungeonId}/trend|players|flow|deaths|monsters).
#
# Makes small random daily tables (run, encd, polar, mon; 20 days, 2026-11-01..20) and monster meta,
# and runs the reference implementation (data-analysis dashboard_v3/backend/period.py `dungeon`) on
# them. Writes dungeon.json next to this file: the tables in ClickHouse JSON shape (what the loader
# reads), the meta rows and the reference output for each query case.
# src/dungeons/dungeon-calc.spec.ts compares.
#
# Run (only when the cases or period.py change; the output is committed):
#   python test/fixtures/reference/make-dungeon.py <data-analysis>/dashboard_v3/backend
import json, os, random, sys
from types import SimpleNamespace

sys.path.insert(0, sys.argv[1])
import period  # noqa: E402

random.seed(20261209)
DAYS = [f'2026-11-{d:02d}' for d in range(1, 21)]
LABELS = [d[5:7] + '/' + d[8:10] for d in DAYS]
# Dungeon kinds and stages as in the data: the unknown kind only has stage 1 and must be ignored.
PLACES = [(k, s) for k in period.KINDS for s in period.STAGES] + [('종류 모름', 1)]
# Monster places: dungeon stages plus the field and the unknown kind, which a dungeon never counts.
MON_PLACES = [f'{k}|{s}' for k, s in PLACES if k in period.KINDS] + ['필드|0', '종류 모름|1']
# role·tier as in mart.meta_monsters. `ghost` has no meta row (role null: kept in the table);
# `storm_spawn` is a boss summon (left out of the table).
MONSTERS = {
    'small_zombie': ('작은 좀비', 'mob', 'weak'),
    'skeleton': ('스켈레톤', 'mob', 'medium'),
    'cave_spider': ('동굴 거미', 'mob', 'weak'),
    'iron_guardian': ('철 수호자', 'midboss', 'strong'),
    'stormcrest_stage_5': ('폭풍 볏', 'boss', 'boss'),
    'storm_spawn': ('폭풍 새끼', 'summon', 'summon'),
    'wither_knight': ('위더 기사', 'mob', 'strong'),
}
MON_IDS = sorted(list(MONSTERS) + ['ghost'])
CASES = [
    {'dungeon': '숲', 'to': '2026-11-20', 'days': 7},
    {'dungeon': '숲', 'to': '2026-11-20', 'days': 7, 'stage': 3},
    {'dungeon': '바위산', 'to': '2026-11-03', 'days': 7},  # view and trend cut at the first day
    {'dungeon': '광산', 'to': '2026-11-15', 'days': 1, 'scope': 'all'},
    {'dungeon': '광산', 'to': '2026-11-10', 'days': 3, 'scope': 'all', 'stage': 2, 'mapStage': 4},  # mapStage ignored
    {'dungeon': '네더', 'to': '2026-11-20', 'days': 20, 'mapStage': 5},  # no polar rows at all
    {'dungeon': '숲', 'to': '2026-11-12', 'days': 2, 'mapStage': 4},
    {'dungeon': '바위산', 'to': '2026-11-06', 'days': 4, 'stage': 5},
    {'dungeon': '숲', 'to': '2026-11-09', 'days': 1, 'stage': 2},  # one day, one stage: few rows
]


def vec(size, hi):
    return [random.randint(0, hi) for _ in range(size)]


def hist(values, count):
    h = {}
    for _ in range(count):
        v = random.choice(values); h[v] = h.get(v, 0) + 1
    return h


def ch_hist(h):
    return {str(v): str(n) for v, n in h.items()}


def flat(h):
    return [x for v, n in sorted(h.items()) for x in (v, n)]


tables = {'run': [], 'encd': [], 'polar': [], 'mon': []}
py = {name: [] for name in tables}
for di, day in enumerate(DAYS):
    last = di == len(DAYS) - 1
    for kind, stage in PLACES:
        # Some days have no row for a place (zeros in the API); the last day always has.
        if last or random.random() < 0.6:
            enc = random.randint(0, 40); deaths = random.randint(0, enc // 4)
            tables['encd'].append({'day': day, 'kind': kind, 'stage': str(stage), 'enc': str(enc), 'deaths': str(deaths)})
            py['encd'].append([di, kind, stage, enc, deaths])
        if last or random.random() < 0.5:
            c = vec(4, 6); r = {'n': sum(c), 'died': random.randint(0, 3), 'encR': random.randint(0, 80), 'c': c, 'lb': vec(5, 3),
                                'ab': vec(3, 3), 'eb': vec(4, 3), 'pm': vec(8, 2), 'nf': random.randint(0, 3), 'tf': vec(4, 3), 'tg': vec(5, 3)}
            tables['run'].append({'day': day, 'kind': kind, 'stage': str(stage),
                                  **{k: [str(x) for x in v] if isinstance(v, list) else str(v) for k, v in r.items()}})
            py['run'].append([di, kind, stage] + list(r.values()))
        # 네더 has no polar rows: the map stage then falls back to stage 2 (all zeros, tie).
        if kind != '네더':
            for layer in range(3):
                if random.random() < 0.3:
                    cells = vec(60, 2)
                    tables['polar'].append({'day': day, 'kind': kind, 'stage': str(stage), 'layer': str(layer),
                                            'cells': [str(x) for x in cells]})
                    py['polar'].append([di, kind, stage, layer, cells])
    # Rows in (day, monster, place) order, as the reference meets them: its table order is the
    # tie-break of the monster table (range-agg `ordered`).
    for m in MON_IDS:
        for place in MON_PLACES:
            if random.random() < 0.25:
                enc = random.randint(0, 12); kills = random.randint(0, enc); deaths = random.randint(0, enc // 3)
                solo = random.randint(0, kills); hp_n = random.randint(0, enc); hp_sum = round(random.random() * 60 * hp_n, 2)
                ttk = hist([5, 12, 30, 47, 90, 150, 301], solo); lvl = hist([12, 40, 55, 80, 100, 130], enc)
                dur_k = hist([3, 8, 20, 45], kills); dur_u = hist([10, 60, 200], enc - kills)
                tb_k, tb_u, c11 = vec(9, 3), vec(9, 2), vec(6, 2)
                tables['mon'].append({'day': day, 'monster': m, 'place': place, 'enc': str(enc), 'kills': str(kills),
                                      'deaths': str(deaths), 'solo': str(solo), 'hpSum': hp_sum, 'hpN': str(hp_n),
                                      'ttk': ch_hist(ttk), 'lvl': ch_hist(lvl), 'durK': ch_hist(dur_k), 'durU': ch_hist(dur_u),
                                      'tbK': [str(x) for x in tb_k], 'tbU': [str(x) for x in tb_u], 'c11': [str(x) for x in c11]})
                py['mon'].append([di, m, place, enc, kills, deaths, solo, hp_sum, hp_n, flat(ttk), flat(lvl), flat(dur_k),
                                  flat(dur_u), tb_k, tb_u, c11])

SPECS = {
    'run': (['di', 'kind', 'stage'], [['n', 'n'], ['died', 'n'], ['encR', 'n'], ['c', 'v'], ['lb', 'v'], ['ab', 'v'], ['eb', 'v'],
                                      ['pm', 'v'], ['nf', 'n'], ['tf', 'v'], ['tg', 'v']]),
    'encd': (['di', 'kind', 'stage'], [['enc', 'n'], ['deaths', 'n']]),
    'polar': (['di', 'kind', 'stage', 'layer'], [['cells', 'v']]),
    'mon': (['di', 'monster', 'place'], [['enc', 'n'], ['kills', 'n'], ['deaths', 'n'], ['solo', 'n'], ['hpSum', 'n'], ['hpN', 'n'],
                                         ['ttk', 'h'], ['lvl', 'h'], ['durK', 'h'], ['durU', 'h'], ['tbK', 'v'], ['tbU', 'v'], ['c11', 'v']]),
}
mon_info = {m: {'ko': ko, 'role': role, 'tier': tier} for m, (ko, role, tier) in MONSTERS.items()}
D = SimpleNamespace(days=LABELS, meta={'monInfo': mon_info},
                    T={name: {'name': name, 'keys': SPECS[name][0], 'meas': SPECS[name][1], 'rows': py[name]} for name in SPECS})

cases = []
for case in CASES:
    scope = 'view' if case.get('scope', 'period') == 'period' else 'all'
    result = period.dungeon(D, case['dungeon'], case.get('stage', 0), LABELS[DAYS.index(case['to'])], case['days'],
                            scope, case.get('mapStage'))
    cases.append({'query': case, 'dungeon': result})

out = {'days': DAYS, 'tables': tables,
       'monsters': [{'monster': m, 'ko': ko, 'role': role, 'tier': tier} for m, (ko, role, tier) in MONSTERS.items()],
       'cases': cases}
with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'dungeon.json'), 'w', encoding='utf-8', newline='\n') as f:
    json.dump(out, f, ensure_ascii=False, separators=(',', ':'))
    f.write('\n')
print('dungeon.json', {k: len(v) for k, v in tables.items()}, 'cases', len(cases))
