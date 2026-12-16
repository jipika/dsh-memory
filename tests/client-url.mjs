/**
 * Regression check for the client's host-route resolution.
 *
 * The client must not fetch `/dsh-memory/...` as a root-absolute URL: when DSH
 * is mounted below a reverse-proxy prefix (e.g. `/dsh/`), that bypasses the
 * mount and loses the session. This extracts the `memoryApi` helper from the
 * real client bundle and checks both root and prefixed document bases.
 *
 * Run with:  node tests/client-url.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, '..', 'client.js'), 'utf8');

const marker = 'function memoryApi(';
const at = source.indexOf(marker);
assert.ok(at >= 0, 'memoryApi helper not found in client.js');
const open = source.indexOf('{', at);
let depth = 0;
let end = -1;
for (let i = open; i < source.length; i += 1) {
  if (source[i] === '{') depth += 1;
  else if (source[i] === '}') {
    depth -= 1;
    if (depth === 0) {
      end = i;
      break;
    }
  }
}
assert.ok(end > open, 'unbalanced memoryApi helper');

const helperSource = source.slice(at, end + 1);
const makeApi = (baseURI) =>
  // eslint-disable-next-line no-new-func
  new Function('document', `return (${helperSource});`)({ baseURI });

assert.equal(
  makeApi('https://example.test/')('/settings'),
  '/dsh-memory/settings',
);
assert.equal(
  makeApi('https://example.test/dsh/')('/settings'),
  '/dsh/dsh-memory/settings',
);
assert.equal(
  makeApi('https://example.test/dsh/')('/content?target=global'),
  '/dsh/dsh-memory/content?target=global',
);
assert.equal(
  makeApi('https://example.test/dsh/')('/activity?turn=7&sessionId=a%2Fb'),
  '/dsh/dsh-memory/activity?turn=7&sessionId=a%2Fb',
);
assert.equal(
  makeApi(undefined)('/settings'),
  '/dsh-memory/settings',
);

assert.ok(
  !/fetch\(\s*["']\/dsh-memory/.test(source),
  'client.js still contains a root-absolute /dsh-memory fetch',
);

console.log('client-url: ok');
