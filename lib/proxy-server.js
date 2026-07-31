const express = require('express');
const { createProxyMiddleware } = require('http-proxy-middleware');
const { HttpsProxyAgent } = require('https-proxy-agent');

const DEFAULT_RESPONSE_HEADERS = Object.freeze({
  'Access-Control-Allow-Headers':
    'Origin, X-Requested-With, Content-Type, Accept, X-CSRF-Token',
  'Access-Control-Allow-Methods': 'PUT,POST,GET,DELETE,OPTIONS,PATCH',
});

const PROXY_MANAGED_CORS_HEADERS = new Set([
  'access-control-allow-origin',
  'access-control-allow-credentials',
]);

function appendVaryOrigin(value) {
  const entries = (Array.isArray(value) ? value.join(',') : value || '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (!entries.some((entry) => entry.toLowerCase() === 'origin')) entries.push('Origin');
  return entries.join(', ');
}

function setResponseHeader(headers, name, value) {
  const existing = Object.keys(headers).find(
    (header) => header.toLowerCase() === name.toLowerCase() && header !== name,
  );
  if (existing) delete headers[existing];
  headers[name] = value;
}

const DEFAULT_CONFIG = Object.freeze({
  target: 'https://api.example.com',
  upstreamProxy: 'http://127.0.0.1:8080',
  host: '127.0.0.1',
  port: 5003,
  paths: ['/api/*'],
  pathRewrite: {},
  requestHeaders: {},
  responseHeaders: {},
});

function assertUrl(value, fieldName) {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${fieldName} 不是有效的 URL`);
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error(`${fieldName} 仅支持 HTTP 或 HTTPS`);
  }
}

function normalizeHeaders(headers = {}, fieldName = '自定义响应头', forbidCors = false) {
  if (!headers || typeof headers !== 'object' || Array.isArray(headers)) {
    throw new Error(`${fieldName}必须是键值对象`);
  }

  return Object.fromEntries(
    Object.entries(headers).map(([rawName, rawValue]) => {
      const name = String(rawName).trim();
      const value = String(rawValue);
      if (!name || !/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name)) {
        throw new Error(`Header 名称无效: ${rawName}`);
      }
      if (forbidCors && PROXY_MANAGED_CORS_HEADERS.has(name.toLowerCase())) {
        throw new Error('自定义响应头不能覆盖代理管理的 CORS 来源或凭据策略');
      }
      if (/[\r\n]/.test(value)) {
        throw new Error(`Header ${name} 的值不能包含换行符`);
      }
      return [name, value];
    }),
  );
}

function normalizePathRewrite(pathRewrite = {}) {
  if (!pathRewrite || typeof pathRewrite !== 'object' || Array.isArray(pathRewrite)) {
    throw new Error('路径重写规则必须是键值对象');
  }

  return Object.fromEntries(
    Object.entries(pathRewrite).map(([rawPattern, rawReplacement]) => {
      const pattern = String(rawPattern).trim();
      const replacement = String(rawReplacement);
      if (!pattern || /[\r\n]/.test(pattern) || /[\r\n]/.test(replacement)) {
        throw new Error('路径重写规则不能包含空值或换行符');
      }
      try {
        new RegExp(pattern);
      } catch (error) {
        throw new Error(`路径重写正则无效: ${pattern}（${error.message}）`);
      }
      return [pattern, replacement];
    }),
  );
}

function normalizeConfig(config = {}) {
  const supplied = Object.fromEntries(
    Object.entries(config).filter(([, value]) => value !== undefined),
  );
  const normalized = {
    ...DEFAULT_CONFIG,
    ...supplied,
    pathRewrite: normalizePathRewrite(supplied.pathRewrite),
    requestHeaders: normalizeHeaders(supplied.requestHeaders, '自定义请求头'),
    responseHeaders: normalizeHeaders(supplied.responseHeaders, '自定义响应头', true),
  };

  normalized.port = Number(normalized.port);
  if (!Number.isInteger(normalized.port) || normalized.port < 1024 || normalized.port > 65535) {
    throw new Error('端口必须是 1024 到 65535 之间的整数');
  }
  if (normalized.host !== '127.0.0.1' && normalized.host !== 'localhost') {
    throw new Error('为保证安全，服务仅允许监听本机地址');
  }
  assertUrl(normalized.target, '目标服务');
  if (normalized.upstreamProxy) {
    assertUrl(normalized.upstreamProxy, '上游代理');
  }
  if (!Array.isArray(normalized.paths)) {
    throw new Error('代理路径配置无效');
  }
  normalized.paths = [
    ...new Set(
      normalized.paths.map((path) => {
        if (typeof path !== 'string') throw new Error('代理路径配置无效');
        const trimmed = path.trim();
        if (!trimmed.startsWith('/') || /[\r\n?#]/.test(trimmed)) {
          throw new Error(`代理路径无效: ${path}`);
        }
        return trimmed;
      }),
    ),
  ];
  if (normalized.paths.length === 0) throw new Error('至少需要配置一个代理路径');
  return normalized;
}

function createProxyServer(config = {}, hooks = {}) {
  const settings = normalizeConfig(config);
  const log = typeof hooks.onLog === 'function' ? hooks.onLog : () => {};
  const status = typeof hooks.onStatus === 'function' ? hooks.onStatus : () => {};
  const app = express();
  let server;

  app.disable('x-powered-by');
  app.use((req, res, next) => {
    const startedAt = Date.now();
    const timestamp = new Date().toISOString();
    log({ level: 'info', timestamp, message: `${req.method} ${req.url}` });
    res.once('finish', () => {
      log({
        level: res.statusCode >= 400 ? 'error' : 'info',
        timestamp: new Date().toISOString(),
        message: `${req.method} ${req.url} → ${res.statusCode} (${Date.now() - startedAt}ms)`,
      });
    });
    next();
  });

  const proxyOptions = {
    target: settings.target,
    changeOrigin: true,
    pathRewrite: settings.pathRewrite,
    // http-proxy merges these before constructing ClientRequest. Do not inject them through
    // onProxyReq: with a tunnelling upstream agent the request can already have sent headers
    // by the time that event is delivered.
    headers: settings.requestHeaders,
    onProxyRes(proxyRes, req) {
      const origin = req.headers.origin;
      if (origin) {
        setResponseHeader(proxyRes.headers, 'Access-Control-Allow-Origin', origin);
        setResponseHeader(proxyRes.headers, 'Access-Control-Allow-Credentials', 'true');
      }
      for (const [name, value] of Object.entries({
        ...DEFAULT_RESPONSE_HEADERS,
        ...settings.responseHeaders,
      })) {
        setResponseHeader(proxyRes.headers, name, value);
      }
      if (origin) {
        proxyRes.headers.vary = appendVaryOrigin(proxyRes.headers.vary);
      }
    },
    onError(error, req, res) {
      log({
        level: 'error',
        timestamp: new Date().toISOString(),
        message: `${req.method} ${req.url} → 代理失败: ${error.message}`,
      });
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
      }
      res.end(JSON.stringify({ error: '代理目标暂时不可用' }));
    },
  };

  if (settings.upstreamProxy) {
    proxyOptions.agent = new HttpsProxyAgent(settings.upstreamProxy);
  }

  const middleware = createProxyMiddleware(proxyOptions);
  for (const path of settings.paths) {
    app.all(path, middleware);
  }

  return {
    config: settings,
    get running() {
      return Boolean(server?.listening);
    },
    start() {
      if (server?.listening) return Promise.resolve(settings);
      return new Promise((resolve, reject) => {
        server = app.listen(settings.port, settings.host);
        server.once('listening', () => {
          status({ running: true, config: settings });
          resolve(settings);
        });
        server.once('error', (error) => {
          server = undefined;
          reject(error);
        });
      });
    },
    stop() {
      if (!server?.listening) return Promise.resolve();
      return new Promise((resolve, reject) => {
        server.close((error) => {
          if (error) return reject(error);
          server = undefined;
          status({ running: false, config: settings });
          resolve();
        });
      });
    },
  };
}

module.exports = {
  DEFAULT_CONFIG,
  DEFAULT_RESPONSE_HEADERS,
  createProxyServer,
  normalizeConfig,
};
