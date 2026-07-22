const test = require('node:test');
const assert = require('node:assert/strict');
const { parseCurlHeaders } = require('../desktop/renderer/curl-parser');

test('parseCurlHeaders extracts headers and cookie without decoding values', () => {
  assert.deepEqual(
    parseCurlHeaders("curl 'https://example.com' -H 'Accept: application/json' -b 'sid=a%2Fb; theme=dark'"),
    [
      { name: 'Accept', value: 'application/json' },
      { name: 'Cookie', value: 'sid=a%2Fb; theme=dark' },
    ],
  );
});

test('parseCurlHeaders supports multiline and long options', () => {
  const command = `curl https://example.com \\
    --header="Authorization: Bearer token" \\
    --header 'X-Trace: abc' \\
    --cookie='session=one'`;
  assert.deepEqual(parseCurlHeaders(command), [
    { name: 'Authorization', value: 'Bearer token' },
    { name: 'X-Trace', value: 'abc' },
    { name: 'Cookie', value: 'session=one' },
  ]);
});

test('parseCurlHeaders keeps the last value for duplicate header names', () => {
  assert.deepEqual(
    parseCurlHeaders("curl https://example.com -H 'Accept: text/plain' -H 'accept: application/json'"),
    [{ name: 'accept', value: 'application/json' }],
  );
});

test('parseCurlHeaders rejects non-curl input and unclosed quotes', () => {
  assert.throws(() => parseCurlHeaders('Cookie: a=1'), /curl/);
  assert.throws(() => parseCurlHeaders("curl -H 'Cookie: a=1"), /未闭合/);
});
