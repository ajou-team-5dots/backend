# Reference values for the main screen API (GET /overview, /overview/difficulty).
#
# Makes small random daily tables (run, encd, diff, prog; 20 days, 2026-11-01..20) and runs the
# reference implementation (data-analysis dashboard_v3/backend/period.py `home`) on them.
# Writes home.json next to this file: the tables in ClickHouse JSON shape (what the loader reads)
# and the reference output for each query case. src/overview/overview-calc.spec.ts compares.
#
# Run (only when the cases or period.py change; the output is committed):
#   python test/fixtures/reference/make-home.py <data-analysis>/dashboard_v3/backend
import json, os, random, sys
from types import SimpleNamespace

sys.path.insert(0, sys.argv[1])
import period  # noqa: E402

random.seed(20261208)
DAYS = [f'2026-11-{d:02d}' for d in range(1, 21)]
LABELS = [d[5:7] + '/' + d[8:10] for d in DAYS]
# Dungeon kinds and stages as in the data: the unknown kind only has stage 1 and must be ignored.
PLACES = [(k, s) for k in period.KINDS for s in period.STAGES] + [('종류 모름', 1)]
DIFF_SCOPES = ['던전 전체'] + period.KINDS
CASES = [
    {'to': '2026-11-20', 'days': 7},
    {'to': '2026-11-03', 'days': 7},  # view cut at the first day, compare period empty
    {'to': '2026-11-20', 'days': 20},  # every day, compare period empty
    {'to': '2026-11-15', 'days': 1},
    {'to': '2026-11-10', 'days': 7},  # default compare period cut (3 days): the API gives none
    # A chosen compare period: as long as the view, before it, all in the data (the API's rule).
    {'to': '2026-11-20', 'days': 3, 'compareTo': '2026-11-09', 'compareDays': 3},
    {'to': '2026-11-08', 'days': 2, 'compareTo': '2026-11-02', 'compareDays': 2},
]


def vec(size, hi):
    return [random.randint(0, hi) for _ in range(size)]


def hist(values, count):
    h = {}
    for _ in range(count):
        v = random.choice(values); h[v] = h.get(v, 0) + 1
    return h


tables = {'run': [], 'encd': [], 'diff': [], 'prog': []}
py = {name: [] for name in tables}
for di, day in enumerate(DAYS):
    last = di == len(DAYS) - 1
    for kind, stage in PLACES:
        # Some days have no row for a place (filled with zeros by the API); the last day always has.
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
    for scope in DIFF_SCOPES:
        if last or random.random() < 0.7:
            enc = random.randint(0, 25); kills = random.randint(0, enc); deaths = random.randint(0, enc // 3)
            hp_n = random.randint(0, enc); hp_sum = round(random.random() * 60 * hp_n, 2)
            ttk = hist([5, 12, 30, 47, 90, 150, 301], random.randint(0, kills))
            tables['diff'].append({'day': day, 'scope': scope, 'enc': str(enc), 'deaths': str(deaths), 'kills': str(kills),
                                   'hpSum': hp_sum, 'hpN': str(hp_n), 'ttk': {str(v): str(n) for v, n in ttk.items()}})
            py['diff'].append([di, scope, enc, deaths, kills, hp_sum, hp_n, [x for v, n in sorted(ttk.items()) for x in (v, n)]])
    if last or random.random() < 0.7:
        kill, mine = vec(6, 50), vec(4, 30)
        tables['prog'].append({'day': day, 'kill': [str(x) for x in kill], 'mine': [str(x) for x in mine]})
        py['prog'].append([di, kill, mine])

SPECS = {
    'run': (['di', 'kind', 'stage'], [['n', 'n'], ['died', 'n'], ['encR', 'n'], ['c', 'v'], ['lb', 'v'], ['ab', 'v'], ['eb', 'v'],
                                      ['pm', 'v'], ['nf', 'n'], ['tf', 'v'], ['tg', 'v']]),
    'encd': (['di', 'kind', 'stage'], [['enc', 'n'], ['deaths', 'n']]),
    'diff': (['di', 'scope'], [['enc', 'n'], ['deaths', 'n'], ['kills', 'n'], ['hpSum', 'n'], ['hpN', 'n'], ['ttk', 'h']]),
    'prog': (['di'], [['kill', 'v'], ['mine', 'v']]),
}
D = SimpleNamespace(days=LABELS, T={name: {'name': name, 'keys': SPECS[name][0], 'meas': SPECS[name][1], 'rows': py[name]} for name in SPECS})

cases = []
for case in CASES:
    cmp_end = LABELS[DAYS.index(case['compareTo'])] if 'compareTo' in case else None
    cases.append({'query': case, 'home': period.home(D, LABELS[DAYS.index(case['to'])], case['days'], cmp_end, case.get('compareDays'))})

out = {'days': DAYS, 'tables': tables, 'cases': cases}
with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'home.json'), 'w', encoding='utf-8', newline='\n') as f:
    json.dump(out, f, ensure_ascii=False, separators=(',', ':'))
    f.write('\n')
print('home.json', {k: len(v) for k, v in tables.items()}, 'cases', len(cases))
