"""Verify fresh/seeded upgrades and SQL constraints in isolated Docker databases.

Creates two databases and keeps them for inspection. Never targets an existing database.
"""
import argparse
from datetime import datetime, timezone
from pathlib import Path
import re
import subprocess

root = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--container', default='medi-cine-uc0609-pg')
parser.add_argument('--prefix', default='uc0609_' + datetime.now(timezone.utc).strftime('%Y%m%d%H%M%S'))
args = parser.parse_args()
if not re.fullmatch(r'[a-z][a-z0-9_]{0,45}', args.prefix):
    parser.error('prefix must be a short lowercase PostgreSQL identifier')


def sql(database, source):
    result = subprocess.run(
        ['docker', 'exec', '-i', args.container, 'psql', '-X', '-U', 'postgres',
         '-d', database, '-v', 'ON_ERROR_STOP=1', '-At'],
        input=source.encode('utf-8'), capture_output=True, check=True)
    return result.stdout.decode('utf-8').strip()


def apply(database, path):
    sql(database, 'BEGIN;\n' + path.read_text(encoding='utf-8') + '\nCOMMIT;')


migrations = sorted((root / 'sql/migrations').glob('*.sql'))
seeds = [root / 'sql/seed/001_seed.sql', root / 'sql/seed/003_uc0609.sql',
         *sorted((root / 'sql/fixtures').glob('*.sql'))]
history = """SELECT md5(jsonb_build_object(
    'layouts',(SELECT jsonb_agg(to_jsonb(x) ORDER BY room_id,layout_version) FROM room_layout_versions x),
    'bookings',(SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM bookings x),
    'tickets',(SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM tickets x),
    'payments',(SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM payments x))::text);"""

for kind in ['fresh', 'upgrade']:
    database = args.prefix + '_' + kind
    subprocess.run(['docker', 'exec', args.container, 'createdb', '-U', 'postgres', database], check=True)
    for path in migrations if kind == 'fresh' else migrations[:-1]:
        apply(database, path)
    for path in seeds:
        apply(database, path)
    before = sql(database, history)
    if kind == 'upgrade':
        apply(database, migrations[-1])
        assert sql(database, history) == before, 'migration rewrote historical data'
    apply(database, root / 'sql/seed/003_uc0609.sql')
    apply(database, root / 'sql/fixtures/003_uc0609_catalogue.sql')
    assert sql(database, history) == before, 'seed rerun rewrote historical data'
    for path in sorted((root / 'sql/tests').glob('*.sql')):
        sql(database, path.read_text(encoding='utf-8'))
    print(f'PASS {kind}: migrations, seeds, historical snapshots, 18 SQL constraint files: {database}', flush=True)
