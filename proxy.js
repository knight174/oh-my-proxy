const { createProxyServer } = require('./lib/proxy-server');

const proxy = createProxyServer(
  {
    target: process.env.TARGET_URL,
    upstreamProxy: process.env.HTTPS_PROXY,
    port: process.env.PORT,
  },
  {
    onLog(entry) {
      console.log(`[${entry.timestamp}] ${entry.message}`);
    },
  },
);

proxy.start().then(
  (config) => {
    console.log(`代理已启动：http://${config.host}:${config.port} -> ${config.target}`);
  },
  (error) => {
    console.error(`代理启动失败：${error.message}`);
    process.exitCode = 1;
  },
);

async function shutdown() {
  await proxy.stop();
  process.exit(0);
}

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
