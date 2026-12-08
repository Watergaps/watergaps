// The scripts written inline in index.html must at least parse (CI otherwise only
// checks the .js files).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('inline scripts in index.html parse', () => {
  const html = fs.readFileSync(path.join(__dirname, '../../index.html'), 'utf8');
  const scripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.ok(scripts.length > 0);
  scripts.forEach((s, i) => assert.doesNotThrow(() => new Function(s), `inline script #${i + 1}`));
});
