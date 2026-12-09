# Reference values for the monster screen API (GET /monsters/{monsterId}[/outcomes|comparison|readiness|abilities]).
#
# Makes small random daily tables (mon, monb, atk; 20 days, 2026-11-01..20) and monster, ability,
# codex and drop meta, and runs the reference implementation (data-analysis
# dashboard_v3/backend/period.py `monster`) on them. The info card follows export_web.py (its loop
# is repeated below: export_web.py itself only writes a file). Writes monster.json next to this
# file: the tables in ClickHouse JSON shape (what the loader reads), the meta rows and the reference
# output for each query case. src/monsters/monster-calc.spec.ts compares.
#
# Run (only when the cases or period.py change; the output is committed):
#   python test/fixtures/reference/make-monster.py <data-analysis>/dashboard_v3/backend
import json, os, random, sys
from types import SimpleNamespace

sys.path.insert(0, sys.argv[1])
import period  # noqa: E402

random.seed(20261210)
DAYS = [f'2026-11-{d:02d}' for d in range(1, 21)]
LABELS = [d[5:7] + '/' + d[8:10] for d in DAYS]
DUNGEON_PLACES = [f'{k}|{s}' for k in period.KINDS for s in period.STAGES]
# 네더|5 is never visited: a place with no key in the data at all (the API answers zeros).
VISITED = [p for p in DUNGEON_PLACES if p != '네더|5'] + ['필드|0', '종류 모름|1']
# role·tier as in mart.meta_monsters. `mystery` has a meta row without role and tier; `ghost` and
# `wisp` have none: all three share the "no grade" key (role None, tier None). `frost_wraith` is in
# the meta only (no rows: still a 200). `storm_spawn` is a boss summon.
MONSTERS = {
    'small_zombie': ('작은 좀비', 'mob', 'weak'),
    'zombie_brute': ('좀비 대장', 'mob', 'weak'),
    'slime': ('슬라임', 'mob', 'weak'),
    'cave_spider': ('동굴 거미', 'mob', 'weak'),
    'skeleton': ('스켈레톤', 'mob', 'medium'),
    'wither_knight': ('위더 기사', 'mob', 'strong'),
    'frost_wraith': ('서리 망령', 'mob', 'strong'),
    'iron_guardian': ('철 수호자', 'midboss', 'strong'),
    'stormcrest_stage_5': ('폭풍 볏', 'boss', 'boss'),
    'storm_spawn': ('폭풍 새끼', 'summon', 'summon'),
    'mystery': (None, None, None),
}
# Abilities per monster: names by suffix (heavy_slam before slam, blink_strike before blink), boss
# abilities by label (stormcrest_dash stays a boss name), else the kind or the label or the id.
ABILITIES = {
    'small_zombie': ['small_zombie_melee', 'small_zombie_dash'],
    'zombie_brute': ['zombie_brute_melee', 'zombie_brute_claw', 'zombie_brute_heavy_slam'],
    'slime': ['slime_melee', 'slime_bolt'],
    'skeleton': ['skeleton_bolt', 'skeleton_melee'],
    'wither_knight': ['wither_knight_blink_strike', 'wither_knight_combo', 'wither_knight_melee'],
    'iron_guardian': ['iron_guardian_special', 'iron_guardian_slam', 'iron_guardian_melee'],
    'stormcrest_stage_5': ['stormcrest_thunder', 'stormcrest_dash'],
    'storm_spawn': ['storm_spawn_explosion'],
    'ghost': ['ghost_wail', 'ghost_flash'],
    'mystery': ['mystery_touch'],
    'wisp': ['wisp_melee'],
}
# ability -> (kind, kindKo, label). mystery_touch has no meta row (kind '', name = its id).
ABILITY_META = {
    'small_zombie_melee': ('melee', '근접', '물어뜯기'), 'small_zombie_dash': ('melee', '근접', '달려들기'),
    'zombie_brute_melee': ('melee', '근접', '주먹'), 'zombie_brute_claw': ('melee', '근접', '할퀴기'),
    'zombie_brute_heavy_slam': ('special', '특수', '땅 내려치기'),
    'slime_melee': ('melee', '근접', '몸통 박치기'), 'slime_bolt': ('ranged', '원거리', '점액 뱉기'),
    'skeleton_bolt': ('ranged', '원거리', '화살'), 'skeleton_melee': ('melee', '근접', '뼈 휘두르기'),
    'wither_knight_blink_strike': ('special', '특수', '그림자 일격'), 'wither_knight_combo': ('melee', '근접', '연타'),
    'wither_knight_melee': ('melee', '근접', '베기'),
    'iron_guardian_special': ('special', '특수', '철벽'), 'iron_guardian_slam': ('special', '특수', '내려찍기'),
    'iron_guardian_melee': ('melee', '근접', '주먹'),
    'stormcrest_thunder': ('ranged', '원거리', '천둥 낙뢰'), 'stormcrest_dash': ('special', '특수', '폭풍 돌진'),
    'storm_spawn_explosion': ('special', '특수', '자폭'),
    'ghost_wail': ('ranged', '원거리', '울부짖음'), 'ghost_flash': ('special', '특수', '번쩍임'),
    'wisp_melee': ('melee', '', '불꽃'),
    'cave_spider_slam': ('melee', '근접', '덮치기'), 'cave_spider_bite': ('melee', '근접', '독니'),
    'cave_spider_web': ('special', '특수', '거미줄'),
}
RANDOM_MONS = sorted(ABILITIES)
# Places each monster stays at; wisp only at the field and the unknown kind (no comparison unit).
HOME = {m: random.sample([p for p in VISITED if p not in ('필드|0', '종류 모름|1')], 4) + ['필드|0']
        for m in RANDOM_MONS}
HOME['wisp'] = ['필드|0', '종류 모름|1']
HOME['ghost'] = HOME['ghost'] + ['종류 모름|1']
HOME['wither_knight'] = HOME['wither_knight'] + ['종류 모름|1']
DIMS = {'wi': 7, 'lb': 5, 'at': 6}
PLAYERS = list(range(1, 13))
CODEX = [
    {'monster': 'small_zombie', 'maxHp': 20, 'attackDamage': 3.5, 'attackInterval': 1.2, 'attackRange': 2, 'movementSpeed': 0.23,
     'detectionRange': 16, 'pursuitRange': 24, 'rank': 1, 'name': '작은 좀비', 'nameEn': 'Small Zombie', 'tier': 'weak'},
    {'monster': 'skeleton', 'maxHp': 24, 'attackDamage': None, 'attackInterval': 2, 'attackRange': 12, 'movementSpeed': 0.25,
     'detectionRange': None, 'pursuitRange': None, 'rank': None, 'name': '스켈레톤', 'nameEn': None, 'tier': 'medium'},
    # In the codex without any value (a real row of the view looks like this).
    {'monster': 'storm_spawn', 'maxHp': None, 'attackDamage': None, 'attackInterval': None, 'attackRange': None, 'movementSpeed': None,
     'detectionRange': None, 'pursuitRange': None, 'rank': None, 'name': None, 'nameEn': None, 'tier': None},
    {'monster': 'frost_wraith', 'maxHp': 80, 'attackDamage': 9, 'attackInterval': 1.5, 'attackRange': 3, 'movementSpeed': 0.3,
     'detectionRange': 20, 'pursuitRange': 30, 'rank': 3, 'name': '서리 망령', 'nameEn': None, 'tier': 'strong'},
]
# mart.meta_drops rows (i order inside a monster; a NULL p·q item is left out by the API).
DROPS = [
    {'monster': 'small_zombie', 'kills': '120', 'i': '0', 'name': '썩은 살점', 'rarity': 'common', 'p': 0.62, 'q': 1.4},
    {'monster': 'small_zombie', 'kills': '120', 'i': '1', 'name': '철 조각', 'rarity': 'uncommon', 'p': None, 'q': None},
    {'monster': 'small_zombie', 'kills': '120', 'i': '2', 'name': '당근', 'rarity': 'rare', 'p': 0.05, 'q': 1},
    {'monster': 'frost_wraith', 'kills': '0', 'i': '0', 'name': '얼음 결정', 'rarity': 'rare', 'p': 0.3, 'q': 2},
]
CASES = [
    {'monster': 'small_zombie', 'place': '전체', 'to': '2026-11-20', 'days': 7},
    {'monster': 'small_zombie', 'place': HOME['small_zombie'][0], 'to': '2026-11-20', 'days': 7, 'group': 'place'},
    {'monster': 'small_zombie', 'place': HOME['small_zombie'][1], 'to': '2026-11-20', 'days': 7, 'group': 'place',
     'cmpPlace': HOME['zombie_brute'][0], 'dim': 'at', 'scope': 'all'},
    {'monster': 'skeleton', 'place': '필드|0', 'to': '2026-11-20', 'days': 5, 'dim': 'lb'},
    {'monster': 'wither_knight', 'place': '종류 모름|1', 'to': '2026-11-12', 'days': 3, 'scope': 'all', 'dim': 'at'},
    {'monster': 'ghost', 'place': '전체', 'to': '2026-11-03', 'days': 7},  # cut at the first day; no grade
    {'monster': 'mystery', 'place': '전체', 'to': '2026-11-20', 'days': 20, 'scope': 'all', 'group': 'place'},
    {'monster': 'cave_spider', 'place': '전체', 'to': '2026-11-16', 'days': 7},  # ties (see below)
    {'monster': 'cave_spider', 'place': '전체', 'to': '2026-11-16', 'days': 7, 'group': 'place', 'dim': 'lb'},
    {'monster': 'wisp', 'place': '전체', 'to': '2026-11-20', 'days': 7, 'group': 'place'},  # no dungeon place
    {'monster': 'iron_guardian', 'place': HOME['iron_guardian'][2], 'to': '2026-11-20', 'days': 1},  # one day
    {'monster': 'stormcrest_stage_5', 'place': '전체', 'to': '2026-11-20', 'days': 10, 'scope': 'all', 'dim': 'lb'},
    {'monster': 'storm_spawn', 'place': '전체', 'to': '2026-11-20', 'days': 7},  # a summon: no unit
    {'monster': 'zombie_brute', 'place': '네더|5', 'to': '2026-11-20', 'days': 7, 'group': 'place'},  # never there
    {'monster': 'frost_wraith', 'place': '전체', 'to': '2026-11-20', 'days': 7, 'dim': 'at'},  # meta only
]


def vec(size, hi):
    return [random.randint(0, hi) for _ in range(size)]


def hist(values, count):
    h = {}
    for _ in range(count):
        v = random.choice(values); h[v] = h.get(v, 0) + 1
    return h


def mon_row(enc):
    kills = random.randint(0, enc); deaths = random.randint(0, enc // 3); solo = random.randint(0, kills)
    hp_n = random.randint(0, enc)
    return {'enc': enc, 'kills': kills, 'deaths': deaths, 'solo': solo, 'hpSum': round(random.random() * 60 * hp_n, 2), 'hpN': hp_n,
            'ttk': hist([5, 12, 30, 47, 90, 150, 301], solo), 'lvl': hist([12, 40, 55, 80, 100, 130], enc),
            'durK': hist([3, 8, 20, 45, 130], kills), 'durU': hist([10, 60, 200, 700], enc - kills),
            'tbK': vec(9, 3), 'tbU': vec(9, 2), 'c11': vec(6, 2)}


def atk_row(use, dmg=None):
    hit = random.randint(0, use * 2) if use else random.randint(0, 3)
    multi = random.randint(0, hit); ev = hit + multi + random.randint(0, multi)
    return {'use': use, 'hitUse': min(use, random.randint(0, hit)), 'hit': hit, 'multi': multi, 'ev': ev, 'ta': vec(4, 3),
            'pctSum': round(random.random() * 30 * hit, 4), 'pct1Sum': round(random.random() * 20 * hit, 4),
            'dmg': random.randint(0, 6 * hit) if dmg is None else dmg, 'kill': random.randint(0, 2)}


mon, monb, atk = {}, {}, {}  # (di, keys...) -> values


def add_mon(di, m, place, row):
    mon[(di, m, place)] = row
    # Readiness bands: some rows split some encounters into a few bands of each dimension; a few
    # players per band, so some bands have fewer than 5 different players.
    for dim, nb in DIMS.items():
        if random.random() < 0.65:
            continue
        for b in random.sample(range(nb), random.randint(1, 3)):
            enc = random.randint(0, 9); kills = random.randint(0, enc)
            monb[(di, m, place, dim, b)] = {'enc': enc, 'kills': kills, 'deaths': random.randint(0, enc // 2),
                                            'dur': hist([4, 15, 40, 90], enc), 'pl': sorted(random.sample(PLAYERS, random.randint(1, 6)))}


for di in range(len(DAYS)):
    last = di == len(DAYS) - 1
    for m in RANDOM_MONS:
        for place in VISITED:
            # wisp never leaves the field and the unknown kind: no comparison unit of its own.
            p = 0.6 if place in HOME[m] else 0 if m == 'wisp' else 0.03
            if place in HOME[m] and last or random.random() < p:
                add_mon(di, m, place, mon_row(random.randint(0, 18)))
                for ab in ABILITIES[m]:
                    if random.random() < 0.65:
                        atk[(di, m, place, ab)] = atk_row(random.randint(0, 14))

# cave_spider, written by hand for ties over 11/10~11/16 (days 9~15), each decided by the order
# the reference meets rows in (day first), not by key order (`ordered`):
# - its two dungeon places both have 20 encounters there and over every day; 광산|4 is met first
#   (day 9) though 광산|3 sorts first: its place (me_place) and the info card's order. The field has
#   more (25) but is never a comparison unit.
# - two abilities with the same damage and uses: slam is met first (day 9, at the field) though
#   bite's row (광산|3) sorts first. `web` hits without a cast: no row, but its damage counts.
for di, place, enc in [(9, '광산|4', 20), (9, '필드|0', 25), (10, '광산|3', 12), (12, '광산|3', 8)]:
    add_mon(di, 'cave_spider', place, mon_row(enc))
atk[(9, 'cave_spider', '필드|0', 'cave_spider_slam')] = atk_row(10, 50)
atk[(10, 'cave_spider', '광산|3', 'cave_spider_bite')] = atk_row(10, 50)
atk[(12, 'cave_spider', '광산|3', 'cave_spider_web')] = atk_row(0, 20)


def ch_hist(h):
    return {str(v): str(n) for v, n in h.items()}


def flat(h):
    return [x for v, n in sorted(h.items()) for x in (v, n)]


SPECS = {
    'mon': (['di', 'monster', 'place'], [['enc', 'n'], ['kills', 'n'], ['deaths', 'n'], ['solo', 'n'], ['hpSum', 'n'], ['hpN', 'n'],
                                         ['ttk', 'h'], ['lvl', 'h'], ['durK', 'h'], ['durU', 'h'], ['tbK', 'v'], ['tbU', 'v'], ['c11', 'v']]),
    'monb': (['di', 'monster', 'place', 'dim', 'band'], [['enc', 'n'], ['kills', 'n'], ['deaths', 'n'], ['dur', 'h'], ['pl', 's']]),
    'atk': (['di', 'monster', 'place', 'ability'], [['use', 'n'], ['hitUse', 'n'], ['hit', 'n'], ['multi', 'n'], ['ev', 'n'], ['ta', 'v'],
                                                    ['pctSum', 'n'], ['pct1Sum', 'n'], ['dmg', 'n'], ['kill', 'n']]),
}


def ch_value(kind, v):
    """A value as ClickHouse JSONEachRow sends it: (U)Int64 as text, Float64 as a number."""
    if kind == 'h': return ch_hist(v)
    if kind == 's': return [str(1000 + x) for x in v]
    if kind == 'v': return [str(x) for x in v]
    return v if isinstance(v, float) else str(v)


def py_value(kind, v):
    return flat(v) if kind == 'h' else v


tables, py = {}, {}
for name, rows in (('mon', mon), ('monb', monb), ('atk', atk)):
    keys, meas = SPECS[name]
    # Rows in (day, key...) order, as the reference tables: their order is the tie-break (`ordered`).
    items = sorted(rows.items())
    tables[name] = [{'day': DAYS[k[0]], **{c: str(x) if isinstance(x, int) else x for c, x in zip(keys[1:], k[1:])},
                     **{m: ch_value(t, r[m]) for m, t in meas}} for k, r in items]
    py[name] = [list(k) + [py_value(t, r[m]) for m, t in meas] for k, r in items]

mon_info = {m: {'ko': ko, 'role': role, 'tier': tier} for m, (ko, role, tier) in MONSTERS.items()}
D = SimpleNamespace(days=LABELS, meta={'monInfo': mon_info, 'label': {a: v[2] for a, v in ABILITY_META.items()},
                                       'kindKo': {a: v[1] for a, v in ABILITY_META.items()}},
                    T={name: {'name': name, 'keys': SPECS[name][0], 'meas': SPECS[name][1], 'rows': py[name]} for name in SPECS})

cases = []
for case in CASES:
    scope = 'view' if case.get('scope', 'period') == 'period' else 'all'
    end = LABELS[DAYS.index(case['to'])]
    args = (D, case['monster'], case['place'], end, case['days'])
    opts = (case.get('dim', 'wi'), case.get('group', 'grade'), case.get('cmpPlace'))
    result = period.monster(*args, scope, *opts)
    # The API's summary is always the view: the reference's kpi with scope 'view'.
    view = period.monster(*args, 'view', *opts)
    cases.append({'query': case, 'monster': result, 'viewKpi': view['kpi'], 'viewPeriod': view['period']})

# The info card, as export_web.py `main` (monster totals and places over every day, codex). Drops
# follow the API rule (SCREEN_API_GUIDE.md 7장) in the spec, not export_web.py's reward file.
tot, pl = {}, {}
for r in D.T['mon']['rows']:
    m, p, n = r[1], r[2], r[3]
    tot[m] = tot.get(m, 0) + n; pl.setdefault(m, {}); pl[m][p] = pl[m].get(p, 0) + n
codex = {c['monster']: c for c in CODEX}
info = []
for m in sorted(set(tot) | set(MONSTERS)):
    i = mon_info.get(m) or {}
    info.append({'monster': m, 'ko': i.get('ko') or m, 'role': i.get('role'), 'tier': i.get('tier'),
                 'codex': {k: (codex.get(m) or {}).get(k) for k in ('maxHp', 'attackDamage', 'attackInterval', 'attackRange',
                                                                    'detectionRange', 'pursuitRange', 'movementSpeed')},
                 'places': [[p, n] for p, n in sorted(pl.get(m, {}).items(), key=lambda t: -t[1]) if n >= 20]})

out = {'days': DAYS, 'tables': tables,
       'monsters': [{'monster': m, 'ko': ko, 'role': role, 'tier': tier} for m, (ko, role, tier) in MONSTERS.items()],
       'abilities': [{'ability': a, 'kind': k, 'kindKo': ko, 'label': lb} for a, (k, ko, lb) in ABILITY_META.items()],
       'codex': CODEX, 'drops': DROPS, 'info': info, 'cases': cases}
with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'monster.json'), 'w', encoding='utf-8', newline='\n') as f:
    json.dump(out, f, ensure_ascii=False, separators=(',', ':'))
    f.write('\n')
print('monster.json', {k: len(v) for k, v in tables.items()}, 'cases', len(cases))
