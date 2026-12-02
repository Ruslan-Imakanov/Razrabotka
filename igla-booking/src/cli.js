'use strict';
/**
 * Служебные команды:
 *   node src/cli.js set-password <новый пароль>   — сменить пароль админки
 *   node src/cli.js backup                         — сделать резервную копию базы сейчас
 */
const path = require('node:path');
const { loadDotEnv, buildConfig } = require('./config');
const { openDb, createSettings } = require('./db');
const { hashPassword } = require('./admin');

loadDotEnv(path.join(__dirname, '..', '.env'));
const config = buildConfig();
const [cmd, arg] = process.argv.slice(2);
const db = openDb(path.join(config.dataDir, 'igla.db'));

if (cmd === 'set-password') {
  if (!arg || arg.length < 8) { console.error('Пароль — минимум 8 символов: node src/cli.js set-password <пароль>'); process.exit(1); }
  createSettings(db).set('adminPasswordHash', hashPassword(arg));
  db.run('DELETE FROM admin_sessions');
  console.log('Пароль админки изменён. Все входы сброшены.');
} else if (cmd === 'backup') {
  const fs = require('node:fs');
  const dir = path.join(config.dataDir, 'backups');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `igla-manual-${Date.now()}.db`);
  db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  console.log('Копия базы:', file);
} else {
  console.log('Команды: set-password <пароль> | backup');
}
db.close();
