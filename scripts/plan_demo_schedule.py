"""Plan the demo showtimes of 18-31 December 2026 (sql/seed/008_demo_schedule.sql).

Dry run by default: prints the plan per day and stops with an error when a movie gets fewer shows
than asked, a room is booked twice, or a rule below is broken. Nothing touches a database.

    python scripts/plan_demo_schedule.py            # plan and check
    python scripts/plan_demo_schedule.py --write    # also rewrite the seed file
    python scripts/plan_demo_schedule.py --check    # fail when the seed file differs from the plan

The plan is deterministic: the same code gives the same showtimes on every machine.
"""
from collections import Counter, defaultdict
from datetime import date, timedelta
from pathlib import Path
import random
import sys

SEED = Path(__file__).resolve().parents[1] / 'sql/seed/008_demo_schedule.sql'
FIRST, LAST = date(2026, 12, 18), date(2026, 12, 31)
OPEN, LAST_START = 9 * 60, 23 * 60 + 15
CLEANING = 15
GAP = 25  # minutes between two starts of the same movie
KIDS_LATEST, HORROR_EARLIEST, EVENING = 20 * 60 + 30, 10 * 60 + 30, 17 * 60

# Rooms 3-22 of sql/seed/007_demo_rooms.sql.
ROOMS = {n: 'IMAX' if n in (3, 4) else '3D' if n == 5 else '2D' for n in range(3, 23)}

# code: (minutes, shows a day, formats, first day, last day, audience). Minutes are those of seed 006, or more.
D = date
MOVIES = {
    'avengers': (152, 10, '2D 3D IMAX', FIRST, LAST, ''),
    'dune': (151, 10, '2D IMAX', FIRST, LAST, ''),
    'con-mat': (124, 10, '2D', FIRST, LAST, 'horror'),
    'me-min': (113, 10, '2D', FIRST, LAST, ''),
    'trai-giam': (127, 10, '2D', FIRST, LAST, ''),
    'don-hang': (98, 6, '2D', FIRST, LAST, 'horror'),
    'khoi-nguyen': (115, 6, '2D', FIRST, LAST, ''),
    'pororo': (67, 6, '2D', FIRST, LAST, 'kids'),
    'bat-ca': (119, 6, '2D', FIRST, LAST, ''),
    'kinh-hoang': (85, 6, '2D', FIRST, LAST, ''),  # 76 minutes; keeps the 85 minute slots of an earlier plan
    'ba-chua-tuyet': (85, 6, '2D', FIRST, LAST, 'kids'),
    'nguoi-mot-nha': (110, 6, '2D', FIRST, LAST, ''),
    'look-back': (100, 6, '2D', FIRST, LAST, ''),
    'hexed': (110, 6, '2D', FIRST, LAST, 'kids'),
    'wildwood': (132, 6, '2D', FIRST, LAST, ''),
    'ngay-con': (113, 6, '2D', FIRST, D(2026, 12, 24), ''),
    'ma-mut': (90, 6, '2D', FIRST, D(2026, 12, 24), 'kids'),
    'godzilla': (135, 6, '2D IMAX', FIRST, D(2026, 12, 24), ''),
    # Released on 25 December.
    'huyet-thong': (106, 6, '2D', D(2026, 12, 25), LAST, 'horror'),
    'jumanji': (121, 6, '2D', D(2026, 12, 25), LAST, ''),
    'muong-thu': (90, 6, '2D', D(2026, 12, 25), LAST, 'kids'),
}
# Early screenings before the release day: two evening shows each.
EARLY = {
    D(2026, 12, 23): ('huyet-thong', 'jumanji'), D(2026, 12, 24): ('huyet-thong', 'jumanji'),
    D(2026, 12, 30): ('angry-birds',), D(2026, 12, 31): ('angry-birds',),
}
MINUTES = {code: row[0] for code, row in MOVIES.items()} | {'angry-birds': 98}


def clock(minute):
    return f'{minute // 60:02d}:{minute % 60:02d}'


def wanted(day):
    """Shows asked for on `day`, as code -> (count, formats, earliest start, latest start)."""
    out = {}
    for code, (_, count, formats, first, last, audience) in MOVIES.items():
        if first <= day <= last:
            out[code] = (count, formats.split(), HORROR_EARLIEST if audience == 'horror' else OPEN,
                         KIDS_LATEST if audience == 'kids' else LAST_START)
    for code in EARLY.get(day, ()):
        out[code] = (2, ['2D'], 18 * 60, 21 * 60 + 30)
    return out


def attempt(day, seed):
    """Fill the rooms backwards from the last show, so spare time falls in the morning."""
    rng = random.Random(f'{day}/{seed}')
    want = wanted(day)
    left = {code: row[0] for code, row in want.items()}
    # Where each show would ideally start: spread over the day, a little denser towards the evening.
    target = {}
    for code, (count, _, earliest, latest) in want.items():
        phase = rng.uniform(0.15, 0.85)
        target[code] = [earliest + (latest - earliest) * ((i + phase) / count) ** 0.85 for i in range(count)]
    placed = defaultdict(list)
    plan = []
    # Per room, the latest start (first show) or the time by which the next show must be over and cleaned.
    free = {room: (True, LAST_START - 5 * (i % 16)) for i, room in enumerate(rng.sample(sorted(ROOMS), len(ROOMS)))}
    while free:
        room = max(free, key=lambda r: (free[r][1], r))
        empty, limit = free[room]
        best = None
        for code, (count, formats, earliest, latest) in want.items():
            if not left[code] or ROOMS[room] not in formats:
                continue
            start = limit if empty else (limit - MINUTES[code] - CLEANING) // 5 * 5
            if not earliest <= start <= latest or any(abs(other - start) < GAP for other in placed[code]):
                continue
            # The more a show is overdue, the sooner it goes in. IMAX and 3D halls keep their own movies.
            score = target[code][left[code] - 1] - start + rng.uniform(0, 40)
            if ROOMS[room] == '2D' and len(formats) > 1:
                score -= 45
            if best is None or score > best[0]:
                best = (score, code, start)
        if best is None or (best[0] < -90 and limit > 13 * 60):
            if limit > OPEN + 60:
                free[room] = (empty, limit - 5)
            else:
                del free[room]
            continue
        _, code, start = best
        plan.append((room, start, code))
        left[code] -= 1
        placed[code].append(start)
        free[room] = (False, start)
    return sorted(plan), sum(left.values())


def problems(day, plan):
    """Independent check of a finished day."""
    found = []
    want = wanted(day)
    counts = Counter(code for _, _, code in plan)
    for code, (count, formats, earliest, latest) in want.items():
        if counts[code] != count:
            found.append(f'{code}: {counts[code]} of {count} shows')
        starts = sorted(s for _, s, c in plan if c == code)
        if any(b - a < GAP for a, b in zip(starts, starts[1:])):
            found.append(f'{code}: two shows within {GAP} minutes')
        if starts and not (earliest <= starts[0] and starts[-1] <= latest):
            found.append(f'{code}: outside {clock(earliest)}-{clock(latest)}')
        if any(ROOMS[r] not in formats for r, _, c in plan if c == code):
            found.append(f'{code}: wrong room format')
    rooms = defaultdict(list)
    for room, start, code in plan:
        rooms[room].append((start, start + MINUTES[code] + CLEANING))
    for room, slots in rooms.items():
        slots.sort()
        if any(b[0] < a[1] for a, b in zip(slots, slots[1:])):
            found.append(f'room {room}: overlapping shows')
    evening = sum(start >= EVENING for _, start, _ in plan)
    if evening < 0.4 * len(plan):
        found.append(f'only {evening} of {len(plan)} shows start after {clock(EVENING)}')
    return found


def plan_day(day):
    last = None
    for seed in range(4000):
        plan, missing = attempt(day, seed)
        if missing:
            last = f'{missing} shows do not fit'
            continue
        last = problems(day, plan)
        if not last:
            return plan
    raise SystemExit(f'{day}: no plan found ({last})')


def render(days):
    lines = []
    for day, plan in days.items():
        rooms = defaultdict(list)
        for room, start, code in plan:
            rooms[room].append(f'{clock(start)} {code}')
        lines += [f"    ('{day}', {room}, '{', '.join(shows)}')" for room, shows in sorted(rooms.items())]
    return TEMPLATE.replace('@ROWS@', ',\n'.join(lines))


TEMPLATE = '''-- Demo showtimes, 18-31 December 2026, rooms 3-22 (007), movies of 004 and 006.
-- Generated by scripts/plan_demo_schedule.py --write. Change the plan there, not here.
-- Each row: day, room, 'start movie, start movie, ...' in Vietnam time.
-- Safe to run again: a show that exists, or a room that is taken at that time, is skipped.
BEGIN;
SELECT pg_advisory_xact_lock(600709);

CREATE TEMP TABLE demo_plan ON COMMIT DROP AS
WITH codes (code, movie_uuid) AS (VALUES
  ('avengers', '31c8deca-29ad-5c51-906b-bffb1bc1e481'::uuid),
  ('dune', 'eed1a567-9bc3-5773-854f-4cf5fa9f383a'::uuid),
  ('con-mat', '4a642660-638c-586a-9192-c04cf3880769'::uuid),
  ('me-min', '71d3b380-7370-53e3-9d3a-2d66c01e5904'::uuid),
  ('trai-giam', 'ce5286db-dadc-579e-b1b3-47035af1b095'::uuid),
  ('don-hang', 'd380ff95-8bb2-5cf8-bf1f-2a3ab4d8b62e'::uuid),
  ('khoi-nguyen', '672f9d17-ab5d-5364-860f-a8d2ab02e7bd'::uuid),
  ('pororo', '46417ad3-1681-53e6-b33f-d67626590ab5'::uuid),
  ('bat-ca', '8af245d0-1eab-503b-af5b-a437f4176294'::uuid),
  ('kinh-hoang', '7ec978d8-fa65-516f-b259-aef10e71e87b'::uuid),
  ('ba-chua-tuyet', '0c4220bb-ec7e-5194-85e4-1043333895e7'::uuid),
  ('nguoi-mot-nha', '02f18da6-45ef-55a1-b636-af968703dd9f'::uuid),
  ('look-back', '22276d57-0f4b-5f66-aef7-9f8dcb16954d'::uuid),
  ('hexed', '79d26e8a-fdcd-5fcf-8a65-aa2590e20b4e'::uuid),
  ('wildwood', 'b82a1828-f3ad-5362-a325-f355fda591ec'::uuid),
  ('ngay-con', '67b22f1c-c174-58f8-8d77-78bc20fa5cf2'::uuid),
  ('ma-mut', '6dd07f30-c5c8-5286-8b42-7a454b314fbf'::uuid),
  ('godzilla', '74011e51-d598-5c82-8fdf-690551603fa1'::uuid),
  ('huyet-thong', '79ed071b-739d-57f6-900e-ddd6c2427918'::uuid),
  ('jumanji', 'a2bbfa43-2622-5e5e-a3bf-1617f646894e'::uuid),
  ('muong-thu', '78e6f676-4c16-5665-8c46-c813b29337aa'::uuid),
  ('angry-birds', 'a85a29a8-6f7e-5fc9-959a-4758b732930c'::uuid)
), plan (day, room, shows) AS (VALUES
@ROWS@
)
SELECT md5('medi-cine/demo/008/' || p.day || '/' || p.room || '/' || split_part(shown, ' ', 1))::uuid AS public_id,
       m.id AS movie_id, m.duration_min, r.id AS room_id,
       (p.day || ' ' || split_part(shown, ' ', 1) || '+07')::timestamptz AS start_time,
       CASE WHEN split_part(shown, ' ', 1) < '12:00' THEN 'EARLY'
            WHEN extract(isodow FROM p.day::date) >= 6 THEN 'WEEKEND'
            ELSE 'WEEKDAY' END AS pricing_category
FROM plan p
CROSS JOIN LATERAL unnest(string_to_array(p.shows, ', ')) AS shown
JOIN codes c ON c.code = split_part(shown, ' ', 2)
JOIN movies m ON m.public_id = c.movie_uuid AND m.status <> 'INACTIVE' AND m.duration_min IS NOT NULL
JOIN rooms r ON r.name = 'Phòng ' || p.room AND r.status = 'ACTIVE' AND r.layout_version = 1
            AND r.format = ANY(m.supported_formats);

CREATE TEMP TABLE new_shows ON COMMIT DROP AS
WITH inserted AS (
  INSERT INTO showtimes (public_id, movie_id, room_id, start_time, end_time, occupied_until,
                         cleaning_minutes, layout_version, capacity_snapshot, pricing_category, status)
  SELECT d.public_id, d.movie_id, d.room_id, d.start_time,
         d.start_time + make_interval(mins => d.duration_min),
         d.start_time + make_interval(mins => d.duration_min + 15), 15, 1,
         (SELECT count(*) FROM seats s WHERE s.room_id = d.room_id AND s.is_active AND s.retired_at IS NULL),
         d.pricing_category, 'ACTIVE'
  FROM demo_plan d
  ORDER BY d.start_time
  ON CONFLICT DO NOTHING
  RETURNING id, room_id
)
SELECT id, room_id FROM inserted;

INSERT INTO showtime_seats (showtime_id, seat_id)
SELECT n.id, s.id
FROM new_shows n
JOIN seats s ON s.room_id = n.room_id AND s.is_active AND s.retired_at IS NULL;
COMMIT;
'''


def main():
    days = {}
    day = FIRST
    while day <= LAST:
        days[day] = plan = plan_day(day)
        evening = sum(start >= EVENING for _, start, _ in plan)
        print(f'{day}  {len(plan)} shows, {len({r for r, _, _ in plan})} rooms, '
              f'{evening} after {clock(EVENING)}, {clock(min(s for _, s, _ in plan))}-{clock(max(s for _, s, _ in plan))}')
        day += timedelta(days=1)
    print(f'TOTAL {sum(map(len, days.values()))} shows, no conflict')
    output = render(days)
    if '--write' in sys.argv:
        SEED.write_text(output, encoding='utf-8', newline='\n')
        print(f'Wrote {SEED.name}')
    elif '--check' in sys.argv and SEED.read_text(encoding='utf-8') != output:
        raise SystemExit(f'{SEED.name} differs from the plan; run with --write')


if __name__ == '__main__':
    main()
