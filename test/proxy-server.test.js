const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const { createProxyServer, normalizeConfig } = require('../lib/proxy-server');

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function close(server) {
  return new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}

test('normalizeConfig keeps defaults and accepts custom headers', () => {
  const config = normalizeConfig({
    target: undefined,
    port: '5004',
    requestHeaders: { Cookie: 'session=abc' },
    responseHeaders: { 'X-Team': 'frontend' },
  });
  assert.equal(config.target, 'https://api.example.com');
  assert.equal(config.port, 5004);
  assert.deepEqual(config.pathRewrite, {});
  assert.deepEqual(config.requestHeaders, { Cookie: 'session=abc' });
  assert.deepEqual(config.responseHeaders, { 'X-Team': 'frontend' });
});

test('normalizeConfig rejects response header injection', () => {
  assert.throws(
    () => normalizeConfig({ responseHeaders: { 'X-Team': 'ok\r\nInjected: yes' } }),
    /不能包含换行符/,
  );
});

test('normalizeConfig rejects request header injection', () => {
  assert.throws(
    () => normalizeConfig({ requestHeaders: { Cookie: 'session=ok\r\nInjected: yes' } }),
    /不能包含换行符/,
  );
});

test('normalizeConfig protects proxy-managed CORS headers', () => {
  assert.throws(
    () => normalizeConfig({ responseHeaders: { 'Access-Control-Allow-Origin': '*' } }),
    /不能覆盖代理管理的 CORS 来源或凭据策略/,
  );
  assert.throws(
    () => normalizeConfig({ responseHeaders: { 'Access-Control-Allow-Credentials': 'false' } }),
    /不能覆盖代理管理的 CORS 来源或凭据策略/,
  );
});

test('normalizeConfig allows customizing non-security CORS headers', () => {
  const config = normalizeConfig({
    responseHeaders: {
      'Access-Control-Allow-Methods': 'GET,PATCH',
      'Access-Control-Allow-Headers': 'Authorization',
      'Access-Control-Expose-Headers': 'X-Trace-Id',
    },
  });
  assert.deepEqual(config.responseHeaders, {
    'Access-Control-Allow-Methods': 'GET,PATCH',
    'Access-Control-Allow-Headers': 'Authorization',
    'Access-Control-Expose-Headers': 'X-Trace-Id',
  });
});

test('normalizeConfig validates path rewrite rules', () => {
  const config = normalizeConfig({ pathRewrite: { '^/endpoint': '' } });
  assert.deepEqual(config.pathRewrite, { '^/endpoint': '' });
  assert.throws(() => normalizeConfig({ pathRewrite: { '[': '' } }), /正则无效/);
});

test('normalizeConfig trims and deduplicates proxy paths', () => {
  const config = normalizeConfig({ paths: [' /health ', '/api/*', '/health'] });
  assert.deepEqual(config.paths, ['/health', '/api/*']);
});

test('normalizeConfig rejects empty or malformed proxy paths', () => {
  assert.throws(() => normalizeConfig({ paths: [] }), /至少需要配置一个代理路径/);
  assert.throws(() => normalizeConfig({ paths: ['api/users'] }), /代理路径无效/);
  assert.throws(() => normalizeConfig({ paths: ['/api?target=other'] }), /代理路径无效/);
});

test('normalizeConfig restricts proxy ports to the unprivileged range', () => {
  assert.throws(() => normalizeConfig({ port: 1023 }), /1024 到 65535/);
  assert.equal(normalizeConfig({ port: 1024 }).port, 1024);
});

test('proxy uses configured paths, rewrites paths, and adds response/request headers', async (t) => {
  const target = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json', Vary: 'Accept-Encoding' });
    res.end(JSON.stringify({ cookie: req.headers.cookie, team: req.headers['x-team'], url: req.url }));
  });
  const targetPort = await listen(target);
  t.after(() => close(target));

  const portProbe = http.createServer();
  const proxyPort = await listen(portProbe);
  await close(portProbe);

  const proxy = createProxyServer({
    target: `http://127.0.0.1:${targetPort}`,
    upstreamProxy: '',
    port: proxyPort,
    paths: ['/custom/*', '/endpoint/*'],
    pathRewrite: { '^/endpoint': '' },
    requestHeaders: { Cookie: 'session=local', 'X-Team': 'proxy' },
    responseHeaders: { 'X-Team': 'frontend' },
  });
  await proxy.start();
  t.after(() => proxy.stop());

  const response = await fetch(`http://127.0.0.1:${proxyPort}/custom/users`, {
    headers: { Origin: 'http://localhost:3000' },
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-team'), 'frontend');
  assert.equal(response.headers.get('access-control-allow-origin'), 'http://localhost:3000');
  assert.equal(response.headers.get('access-control-allow-credentials'), 'true');
  assert.equal(
    response.headers.get('access-control-allow-methods'),
    'PUT,POST,GET,DELETE,OPTIONS,PATCH',
  );
  assert.equal(response.headers.get('vary'), 'Accept-Encoding, Origin');
  assert.deepEqual(await response.json(), { cookie: 'session=local', team: 'proxy', url: '/custom/users' });

  const rewritten = await fetch(`http://127.0.0.1:${proxyPort}/endpoint/users`);
  assert.deepEqual(await rewritten.json(), { cookie: 'session=local', team: 'proxy', url: '/users' });

  const unmatched = await fetch(`http://127.0.0.1:${proxyPort}/private`);
  assert.equal(unmatched.status, 404);

  const dynamicOrigin = await fetch(`http://127.0.0.1:${proxyPort}/custom/users`, {
    headers: { Origin: 'https://attacker.example' },
  });
  assert.equal(dynamicOrigin.status, 200);
  assert.equal(dynamicOrigin.headers.get('access-control-allow-origin'), 'https://attacker.example');

  const patched = await fetch(`http://127.0.0.1:${proxyPort}/custom/users`, {
    method: 'PATCH',
    headers: { Origin: 'http://localhost:3000' },
  });
  assert.equal(patched.status, 200);
  assert.equal(
    patched.headers.get('access-control-allow-methods'),
    'PUT,POST,GET,DELETE,OPTIONS,PATCH',
  );
});
