"""Build and verify UC01 against a real process and a new disposable Docker database."""
import argparse
from datetime import datetime, timezone
import hashlib
import importlib.metadata
import json
import os
from pathlib import Path
import socket
import subprocess
import time
import urllib.error
import urllib.request
import uuid

from verify_uc01 import GROUPS, ROOT, run

SNAPSHOT = """SELECT md5(jsonb_build_object(
 'movies',(SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM movies x),
 'shows',(SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM showtimes x),
 'inventory',(SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM showtime_seats x),
 'holds',(SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM seat_holds x),
 'bookings',(SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM bookings x),
 'payments',(SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM payments x),
 'tickets',(SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM tickets x),
 'reviews',(SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM reviews x))::text);"""


def command(args, **kwargs):
    result = subprocess.run(args, cwd=ROOT, capture_output=True, **kwargs)
    if result.returncode:
        raise RuntimeError(result.stderr.decode('utf-8', errors='replace'))
    return result.stdout.decode('utf-8').strip()


def sql(container, database, source):
    return command(['docker', 'exec', '-i', container, 'psql', '-X', '-U', 'postgres',
                    '-d', database, '-v', 'ON_ERROR_STOP=1', '-At'], input=source.encode('utf-8'))


class Process:
    def __init__(self, binary, database_url, log):
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            port = sock.getsockname()[1]
        self.base = f'http://127.0.0.1:{port}'
        self.http = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        env = dict(os.environ, DATABASE_URL=database_url, BIND_ADDR=f'127.0.0.1:{port}', SESSION_TTL_SECONDS='28800')
        self.log = log.open('wb')
        self.child = subprocess.Popen([str(binary)], cwd=ROOT, env=env, stdout=self.log,
                                      stderr=subprocess.STDOUT,
                                      creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))

    def status(self, path):
        try:
            response = self.http.open(self.base + path, timeout=5)
        except urllib.error.HTTPError as error:
            response = error
        with response:
            return response.code

    def start(self):
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            if self.child.poll() is not None:
                raise RuntimeError('Server exited; inspect process log')
            try:
                if self.status('/health') == 200:
                    return
            except urllib.error.URLError:
                pass
            time.sleep(0.05)
        raise RuntimeError('Server startup timed out')

    def stop(self):
        if self.child.poll() is None:
            self.child.terminate()
            try:
                self.child.wait(timeout=5)
            except subprocess.TimeoutExpired:
                self.child.kill()
                self.child.wait(timeout=5)
        self.log.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--container', default='medi-cine-uc0609-pg')
    parser.add_argument('--port', type=int, default=55546, help='Host port of that dedicated PostgreSQL container')
    parser.add_argument('--no-build', action='store_true', help='Verify the existing binary; its checksum is always recorded')
    parser.add_argument('--output', type=Path)
    args = parser.parse_args()
    now = datetime.now(timezone.utc)
    name = 'uc01_' + now.strftime('%Y%m%d%H%M%S') + '_' + uuid.uuid4().hex[:8]
    output = args.output or ROOT / 'src/backend/target/uc01' / name
    output.mkdir(parents=True, exist_ok=False)
    report = {'result': 'FAIL', 'database': name, 'executedAt': now.isoformat(), 'checks': {}}
    try:
        report['commit'] = command(['git', 'rev-parse', 'HEAD'])
        report['workingTree'] = command(['git', 'status', '--porcelain'])
        if not args.no_build:
            print('Building integrated backend', flush=True)
            build = subprocess.run(['cargo', 'build', '--locked', '--manifest-path', 'src/backend/Cargo.toml'],
                                   cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
            (output / 'build.log').write_bytes(build.stdout)
            if build.returncode:
                raise RuntimeError('Build failed; inspect build.log')
        binary = ROOT / 'src/backend/target/debug' / ('medi-cine-backend.exe' if os.name == 'nt' else 'medi-cine-backend')
        report['binarySha256'] = hashlib.sha256(binary.read_bytes()).hexdigest()
        report['cargoLockSha256'] = hashlib.sha256((ROOT / 'src/backend/Cargo.lock').read_bytes()).hexdigest()
        report['contractSha256'] = hashlib.sha256((ROOT / 'docs/api/openapi.yaml').read_bytes()).hexdigest()
        report['verificationSha256'] = {p: hashlib.sha256((ROOT / 'scripts' / p).read_bytes()).hexdigest()
                                       for p in ('verify_uc01.py', 'check_uc01_build.py')}
        report['pythonTools'] = {p: importlib.metadata.version(p) for p in ('PyYAML', 'jsonschema')}
        command(['docker', 'exec', args.container, 'createdb', '-U', 'postgres', name])
        report['postgres'] = sql(args.container, name, 'SELECT version();')
        report['migrations'] = {}
        for migration in sorted((ROOT / 'sql/migrations').glob('*.sql')):
            sql(args.container, name, 'BEGIN;\n' + migration.read_text(encoding='utf-8') + '\nCOMMIT;')
            report['migrations'][migration.name] = hashlib.sha256(migration.read_bytes()).hexdigest()
        print('Migrations applied; loading isolated discovery fixture', flush=True)
        fixture = ROOT / 'src/backend/src/http/fixtures/uc01.sql'
        report['fixtureSha256'] = hashlib.sha256(fixture.read_bytes()).hexdigest()
        sql(args.container, name, "SET TIME ZONE 'UTC'; SELECT set_config('uc01.now','" + now.isoformat() + "',false);\n" + fixture.read_text(encoding='utf-8'))
        manifest = {'now': now.isoformat(), 'idPrefix': '01000000-0000-0000-0000-'}
        (output / 'manifest.json').write_text(json.dumps(manifest, indent=2), encoding='utf-8')
        before = sql(args.container, name, SNAPSHOT)
        server = Process(binary, f'postgres://postgres@127.0.0.1:{args.port}/{name}', output / 'server.log')
        try:
            server.start()
            assert server.status('/ready') == 200
            print('Checking public discovery on integrated process', flush=True)
            report['discovery'] = run(server.base + '/api/v1', manifest, GROUPS)
            report['checks']['healthyProbes'] = 'PASS'
        finally:
            server.stop()
        after = sql(args.container, name, SNAPSHOT)
        report['checks']['readOnly'] = 'PASS' if before == after else 'FAIL'
        report['snapshots'] = {'before': before, 'after': after}
        outage = Process(binary, 'postgres://postgres@127.0.0.1:1/postgres?connect_timeout=1', output / 'outage.log')
        try:
            outage.start()
            assert outage.status('/ready') == 503
            print('Checking 503 responses with unreachable database (up to 40s per request)', flush=True)
            report['outage'] = run(outage.base + '/api/v1', manifest, ['outage'])
            report['checks']['outageProbes'] = 'PASS'
        finally:
            outage.stop()
        if all(value == 'PASS' for value in report['checks'].values()) and all(
                report[key]['result'] == 'PASS' for key in ('discovery', 'outage')):
            report['result'] = 'PASS'
    except Exception as error:
        report['error'] = str(error)
    (output / 'report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(json.dumps({'result': report['result'], 'report': str(output / 'report.json'),
                      'groups': report.get('discovery', {}).get('groups', []), 'error': report.get('error')}, indent=2), flush=True)
    return 0 if report['result'] == 'PASS' else 1


if __name__ == '__main__':
    raise SystemExit(main())
