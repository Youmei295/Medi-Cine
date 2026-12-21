"""Export request schemas used by the backend; --check detects contract drift."""
import json
from pathlib import Path
import sys
import yaml

root = Path(__file__).resolve().parents[1]
schemas = yaml.safe_load((root / 'docs/api/openapi.yaml').read_text(encoding='utf-8'))['components']['schemas']
names = ['RegisterInput', 'ProfileInput', 'CredentialInput', 'MovieInput', 'MovieUpdate',
         'RoomInput', 'RoomUpdate', 'LayoutInput', 'ShowtimeInput', 'ShowtimeUpdate',
         'CancelShowtimeInput', 'SeatConfig', 'SeatType', 'Id', 'Category', 'ReviewInput']
output = json.dumps({name: schemas[name] for name in names}, ensure_ascii=False, indent=2) + '\n'
path = root / 'src/backend/src/shared/request_schemas.json'
if '--check' in sys.argv:
    if path.read_text(encoding='utf-8') != output:
        raise SystemExit('Request schema snapshot differs from OpenAPI')
else:
    path.write_text(output, encoding='utf-8')
