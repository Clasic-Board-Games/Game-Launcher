'use strict';
// Every browser script must parse: one stray quote leaves a page stuck on "Loading...".
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

test('front-end scripts parse', () => {
  const dir = path.join(__dirname, '..', 'public');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fe-'));
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.js'))) {
    const copy = path.join(tmp, f.replace(/\.js$/, '.mjs'));
    fs.copyFileSync(path.join(dir, f), copy);
    const r = spawnSync(process.execPath, ['--check', copy], { encoding: 'utf8' });
    assert.equal(r.status, 0, `${f} does not parse:\n${r.stderr}`);
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});
