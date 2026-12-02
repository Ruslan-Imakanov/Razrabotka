'use strict';
const path = require('node:path');
const { loadDotEnv, buildConfig, validateConfig } = require('./config');

loadDotEnv(path.join(__dirname, '..', '.env'));
const config = buildConfig();
const problems = validateConfig(config);
if (problems.length) {
  console.error('Ошибки в настройках (.env):\n - ' + problems.join('\n - '));
  process.exit(1);
}

const { createApp } = require('./app');
const app = createApp(config);

app.listen().then((addr) => {
  app.log.info(`ИГЛА бронирование: http://${addr.address}:${addr.port} · оплата: ${config.paymentMode} · почта: ${config.mail.transport}`);
  if (config.devPages) app.log.info(`Тестовые страницы: ${config.publicUrl}/dev/site и ${config.publicUrl}/dev/booking`);
  app.startJobs();
});

let stopping = false;
async function shutdown(sig) {
  if (stopping) return;
  stopping = true;
  app.log.info(`Получен ${sig}, останавливаюсь…`);
  const force = setTimeout(() => process.exit(1), 10000);
  force.unref();
  try { await app.close(); } catch (e) { console.error(e); }
  process.exit(0);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('unhandledRejection', (e) => app.log.error('unhandledRejection', e && e.stack ? e.stack : e));
