"""Read-only UC01 HTTP acceptance, shared by local tests and integrated binary checks."""
import argparse
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import sys
import urllib.error
import urllib.parse
import urllib.request

from jsonschema import Draft202012Validator, FormatChecker
import yaml

ROOT = Path(__file__).resolve().parents[1]
GROUPS = ('catalogue', 'details', 'showtimes', 'errors')


class Acceptance:
    def __init__(self, base_url, manifest):
        self.base = base_url.rstrip('/')
        self.manifest = manifest
        self.now = datetime.fromisoformat(manifest['now'].replace('Z', '+00:00'))
        self.day = self.now.replace(hour=0, minute=0, second=0, microsecond=0) + timedelta(days=2)
        contract = yaml.safe_load((ROOT / 'docs/api/openapi.yaml').read_text(encoding='utf-8'))
        self.validators = {
            name: Draft202012Validator(
                {'$ref': '#/components/schemas/' + name, 'components': contract['components']},
                format_checker=FormatChecker())
            for name in ('Movie', 'MoviePage', 'Showtime', 'ShowtimePage', 'Error')
        }
        self.http = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        self.requests = []

    def ident(self, suffix):
        return self.manifest['idPrefix'] + f'{suffix:012d}'

    def get(self, path, status=200, code=None, timeout=5):
        try:
            response = self.http.open(self.base + path, timeout=timeout)
        except urllib.error.HTTPError as error:
            response = error
        with response:
            body = json.loads(response.read())
            self.requests.append({'path': path, 'status': response.code})
            assert response.code == status, (path, response.code, status, body)
            assert response.headers.get('X-Request-Id'), path
            assert 'application/json' in response.headers.get('Content-Type', ''), path
            if status >= 400:
                self.validators['Error'].validate(body)
                assert body['requestId'] == response.headers['X-Request-Id'], path
                assert body['code'] == code, (path, body)
            else:
                resource = 'Movie' if path.startswith('/movies') else 'Showtime'
                if 'items' in body:
                    resource += 'Page'
                self.validators[resource].validate(body)
            return body

    def page(self, path, suffixes):
        value = self.get(path)
        assert [v['id'] for v in value['items']] == [self.ident(s) for s in suffixes], (path, value)
        assert value['nextCursor'] is None, path
        return value

    def catalogue(self):
        self.page('/movies', [4, 2, 1])
        self.page('/movies?search=%20eXaMpLe%20', [4, 1])
        self.page('/movies?genre=dRaMa', [4, 1])
        self.page('/movies?genre=Comedy', [2])
        self.page('/movies?status=COMING_SOON', [2])
        self.page('/movies?status=NOW_SHOWING', [4, 1])
        self.page('/movies?search=Film&genre=Drama&status=NOW_SHOWING', [1])
        for query in ('search=NoMatch', 'genre=Unknown', 'genre=Comedy&status=NOW_SHOWING'):
            assert self.page('/movies?' + query, []) == {'items': [], 'nextCursor': None}
        self.page('/movies?search=%25_', [4])
        self.paginate('/movies', [4, 2, 1])
        self.page('/movies?limit=100', [4, 2, 1])

    def details(self):
        movie = self.get('/movies/' + self.ident(1))
        for field, expected in {'title': 'UC01 Example Film', 'durationMinutes': 120,
                                'genres': ['Drama'], 'supportedFormats': ['2D', '3D'],
                                'ageRating': 'T13', 'status': 'NOW_SHOWING',
                                'averageRating': 4.5, 'reviewCount': 2,
                                'posterUrl': None, 'trailerUrl': None}.items():
            assert movie[field] == expected, (field, movie)
        soon = self.get('/movies/' + self.ident(2))
        assert soon['averageRating'] is None and soon['reviewCount'] == 0
        self.page('/showtimes?movieId=' + self.ident(2), [])
        for suffix in (3, 999):
            self.get('/movies/' + self.ident(suffix), 404, 'MOVIE_NOT_FOUND')

    def showtimes(self):
        slots = self.page('/showtimes', [21, 22])['items']
        for slot, minutes, room, fmt in zip(slots, (1019, 1020), (10, 11), ('2D', '3D')):
            assert slot['movieId'] == self.ident(1) and slot['roomId'] == self.ident(room)
            assert slot['format'] == fmt and slot['status'] == 'ACTIVE'
            assert slot['cancellationStatus'] == 'NONE' and slot['layoutVersion'] == 1
            start = self.day + timedelta(minutes=minutes)
            for field, expected in (('startsAt', start), ('endsAt', start + timedelta(minutes=120)),
                                    ('occupiedUntil', start + timedelta(minutes=135))):
                assert slot[field].endswith('Z'), slot
                assert datetime.fromisoformat(slot[field].replace('Z', '+00:00')) == expected
            assert slot['cleaningMinutes'] == 15
            assert self.get('/showtimes/' + slot['id']) == slot
        self.page('/showtimes?movieId=' + self.ident(1), [21, 22])
        self.page('/showtimes?roomId=' + self.ident(10), [21])
        self.page('/showtimes?format=3D', [22])
        date_a = self.day.date().isoformat()
        date_b = (self.day + timedelta(days=1)).date().isoformat()
        self.page('/showtimes?date=' + date_a, [21])
        self.page('/showtimes?date=' + date_b, [22])
        self.page('/showtimes?' + urllib.parse.urlencode({
            'movieId': self.ident(1), 'roomId': self.ident(11), 'format': '3D', 'date': date_b}), [22])
        self.page('/showtimes?roomId=' + self.ident(10) + '&format=3D', [])
        self.page('/showtimes?movieId=' + self.ident(999), [])
        self.paginate('/showtimes', [21, 22])
        self.page('/showtimes?limit=100', [21, 22])
        for suffix in (23, 24, 25, 26, 999):
            self.get('/showtimes/' + self.ident(suffix), 404, 'SHOWTIME_NOT_FOUND')

    def paginate(self, path, expected):
        seen, cursor, cursors = [], None, set()
        while True:
            query = {'limit': 1}
            if cursor is not None:
                assert cursor not in cursors, 'pagination cycle'
                cursors.add(cursor)
                query['cursor'] = cursor
            page = self.get(path + '?' + urllib.parse.urlencode(query))
            seen.extend(v['id'] for v in page['items'])
            cursor = page['nextCursor']
            if cursor is None:
                break
            assert len(cursors) <= len(expected)
        assert seen == [self.ident(s) for s in expected], (path, seen)
        assert len(seen) == len(set(seen))

    def errors(self):
        bad_queries = {
            '/movies': ['search=', 'search=%20%20', 'search=' + 'x' * 201, 'genre=',
                        'genre=' + 'x' * 61, 'status=INACTIVE', 'status=unknown', 'sort=title'],
            '/showtimes': ['date=invalid', 'date=2026-02-30', 'date=2026-2-01',
                           'format=4D', 'movieId=x', 'roomId=', 'status=ACTIVE'],
        }
        for path, queries in bad_queries.items():
            for query in queries + ['limit=0', 'limit=101', 'limit=abc', 'limit=1&limit=2']:
                self.get(path + '?' + query, 400, 'INVALID_QUERY')
            for cursor in ('', 'invalid'):
                self.get(path + '?cursor=' + cursor, 400, 'INVALID_CURSOR')
        for path, changed in (('/movies', {'genre': 'Drama'}), ('/showtimes', {'format': '3D'})):
            cursor = self.get(path + '?limit=1')['nextCursor']
            self.get(path + '?' + urllib.parse.urlencode({'cursor': cursor, **changed}), 400, 'INVALID_CURSOR')
            other = '/showtimes' if path == '/movies' else '/movies'
            self.get(other + '?' + urllib.parse.urlencode({'cursor': cursor}), 400, 'INVALID_CURSOR')

    def outage(self):
        for path in ('/movies', '/movies/' + self.ident(1), '/showtimes', '/showtimes/' + self.ident(21)):
            # A real disconnected SQLx pool can take its default 30s acquisition
            # timeout; closed pools in local tests fail immediately. This is
            # availability/response validation, not a latency acceptance claim.
            self.get(path, 503, 'SERVICE_UNAVAILABLE', timeout=40)


def run(base_url, manifest, groups):
    suite = Acceptance(base_url, manifest)
    results = []
    for group in groups:
        try:
            getattr(suite, group)()
            results.append({'group': group, 'result': 'PASS'})
        except Exception as error:
            results.append({'group': group, 'result': 'FAIL', 'error': str(error)})
    return {'groups': results, 'requests': suite.requests,
            'result': 'PASS' if all(r['result'] == 'PASS' for r in results) else 'FAIL'}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--base-url', required=True, help='HTTP base including /api/v1')
    parser.add_argument('--manifest', type=Path, required=True)
    parser.add_argument('--group', choices=(*GROUPS, 'outage'), action='append')
    parser.add_argument('--output', type=Path)
    args = parser.parse_args()
    report = run(args.base_url, json.loads(args.manifest.read_text(encoding='utf-8')), args.group or GROUPS)
    output = json.dumps(report, ensure_ascii=False, indent=2) + '\n'
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(output, encoding='utf-8')
    print(output)
    return 0 if report['result'] == 'PASS' else 1


if __name__ == '__main__':
    sys.exit(main())
