import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const SERVICE_NAME = 'irobot-wa';
const SERVICE_FILE = `${SERVICE_NAME}.service`;
const SYSTEM_SERVICE_PATH = path.join('/etc/systemd/system', SERVICE_FILE);
const USER_SERVICE_PATH = path.join(os.homedir(), '.config', 'systemd', 'user', SERVICE_FILE);

const rawArgs = process.argv.slice(2);
const flags = new Set(rawArgs.filter((arg) => arg.startsWith('--')));
const action = rawArgs.find((arg) => !arg.startsWith('--')) || 'install';

function log(message) {
  console.log(`[service] ${message}`);
}

function fail(message) {
  console.error(`[service] ${message}`);
  process.exit(1);
}

function isRoot() {
  return process.getuid?.() === 0;
}

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: ROOT_DIR,
      stdio: 'inherit',
      ...options
    });
    child.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} ${args.join(' ')} gagal dengan exit code ${code}`));
    });
    child.on('error', reject);
  });
}

function runCapture(command, args) {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: ROOT_DIR,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    const chunks = [];
    child.stdout.on('data', (chunk) => chunks.push(chunk));
    child.on('exit', (code) => resolve({ ok: code === 0, stdout: Buffer.concat(chunks).toString('utf8') }));
    child.on('error', () => resolve({ ok: false, stdout: '' }));
  });
}

function runWithInput(command, args, input) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: ROOT_DIR,
      stdio: ['pipe', 'ignore', 'inherit']
    });
    child.stdin.end(input);
    child.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} ${args.join(' ')} gagal dengan exit code ${code}`));
    });
    child.on('error', reject);
  });
}

async function pathExists(target) {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

async function commandExists(command) {
  const result = await runCapture('sh', ['-lc', `command -v ${command}`]);
  return result.ok && result.stdout.trim();
}

async function canUsePasswordlessSudo() {
  if (!(await commandExists('sudo'))) return false;
  const result = await runCapture('sudo', ['-n', 'true']);
  return result.ok;
}

// npm next to the node running this script comes first: under sudo, root's PATH often lacks a
// user-installed npm (e.g. ~/.local/bin), and a wrong path makes the service fail to start.
async function resolveNpmPath() {
  const sibling = path.join(path.dirname(process.execPath), 'npm');
  if (await pathExists(sibling)) return sibling;
  const result = await runCapture('sh', ['-lc', 'command -v npm']);
  return result.stdout.trim() || '/usr/bin/npm';
}

function escapeSystemdValue(value) {
  return String(value)
    .replace(/\\/g, '\\\\')
    .replace(/\s/g, (char) => `\\x${char.charCodeAt(0).toString(16).padStart(2, '0')}`);
}

async function serviceContent(mode) {
  const npmPath = await resolveNpmPath();
  if (mode === 'user') {
    return [
      '[Unit]',
      'Description=IrOBot WhatsApp Bot',
      'After=default.target',
      '',
      '[Service]',
      'Type=simple',
      `WorkingDirectory=${escapeSystemdValue(ROOT_DIR)}`,
      `ExecStart=${escapeSystemdValue(npmPath)} start`,
      'Restart=always',
      'RestartSec=10',
      'StartLimitIntervalSec=0',
      'Environment=NODE_ENV=production',
      '',
      '[Install]',
      'WantedBy=default.target',
      ''
    ].join('\n');
  }

  const owner = await serviceUser();
  return [
    '[Unit]',
    'Description=IrOBot WhatsApp Bot',
    'After=network-online.target',
    'Wants=network-online.target',
    '',
    '[Service]',
    'Type=simple',
    ...(owner ? [`User=${owner.user}`, `Group=${owner.group}`, `Environment=HOME=${escapeSystemdValue(owner.home)}`] : []),
    `WorkingDirectory=${escapeSystemdValue(ROOT_DIR)}`,
    `ExecStart=${escapeSystemdValue(npmPath)} start`,
    'Restart=always',
    'RestartSec=10',
    'StartLimitIntervalSec=0',
    'Environment=NODE_ENV=production',
    '',
    '[Install]',
    'WantedBy=multi-user.target',
    ''
  ].join('\n');
}

// The system service runs as the user who owns the checkout (not root), so files the bot writes
// stay editable by that user. --as-root keeps the old behaviour.
async function serviceUser() {
  if (flags.has('--as-root')) return null;
  const stat = await fs.stat(ROOT_DIR);
  if (stat.uid === 0) return null;
  const user = (await runCapture('id', ['-nu', String(stat.uid)])).stdout.trim();
  const group = (await runCapture('id', ['-ng', String(stat.uid)])).stdout.trim() || user;
  const home = (await runCapture('sh', ['-c', `getent passwd ${JSON.stringify(user)} | cut -d: -f6`])).stdout.trim() || `/home/${user}`;
  return /^[a-z_][a-z0-9_-]*$/i.test(user) ? { user, group, home } : null;
}

// Lets the service user restart only this unit without a password (used by ,update / ,restartbot),
// so LINUX_SUDO_PASSWORD no longer has to sit in .env.
async function writeSudoers(owner) {
  const systemctlPath = (await runCapture('sh', ['-c', 'command -v systemctl'])).stdout.trim() || '/usr/bin/systemctl';
  const target = `/etc/sudoers.d/${SERVICE_NAME}`;
  const content = `${owner.user} ALL=(root) NOPASSWD: ${systemctlPath} --no-block restart ${SERVICE_FILE}, ${systemctlPath} restart ${SERVICE_FILE}\n`;
  const temp = path.join(os.tmpdir(), `${SERVICE_NAME}.sudoers.${process.pid}`);
  await fs.writeFile(temp, content, { mode: 0o440 });
  try {
    await run('visudo', ['-cf', temp]);
    if (isRoot()) await run('install', ['-m', '0440', '-o', 'root', '-g', 'root', temp, target]);
    else await run('sudo', ['-n', 'install', '-m', '0440', '-o', 'root', '-g', 'root', temp, target]);
    log(`Sudoers restart dibuat: ${target}`);
  } finally {
    await fs.rm(temp, { force: true });
  }
}

async function resolveMode() {
  if (flags.has('--user') || flags.has('--user-service')) return 'user';
  if (flags.has('--system') || flags.has('--system-service')) return 'system';
  if (action !== 'install') {
    if (await pathExists(SYSTEM_SERVICE_PATH)) return 'system';
    if (await pathExists(USER_SERVICE_PATH)) return 'user';
  }
  if (isRoot() || await canUsePasswordlessSudo()) return 'system';
  return 'user';
}

async function systemctl(mode, args) {
  if (mode === 'user') return run('systemctl', ['--user', ...args]);
  if (isRoot()) return run('systemctl', args);
  if (await canUsePasswordlessSudo()) return run('sudo', ['-n', 'systemctl', ...args]);
  throw new Error('Mode system butuh sudo. Jalankan `sudo npm run service:install` atau pakai `npm run service:install -- --user`.');
}

async function writeSystemService(content) {
  if (isRoot()) {
    await fs.writeFile(SYSTEM_SERVICE_PATH, content);
    return SYSTEM_SERVICE_PATH;
  }
  if (await canUsePasswordlessSudo()) {
    await runWithInput('sudo', ['-n', 'tee', SYSTEM_SERVICE_PATH], content);
    return SYSTEM_SERVICE_PATH;
  }
  throw new Error('Install system service butuh sudo. Jalankan `sudo npm run service:install` atau pilih user service.');
}

async function writeUserService(content) {
  await fs.mkdir(path.dirname(USER_SERVICE_PATH), { recursive: true });
  await fs.writeFile(USER_SERVICE_PATH, content);
  return USER_SERVICE_PATH;
}

async function install(mode) {
  const target = mode === 'system'
    ? await writeSystemService(await serviceContent(mode))
    : await writeUserService(await serviceContent(mode));

  log(`Service file dibuat: ${target}`);
  if (mode === 'system') {
    const owner = await serviceUser();
    if (owner) {
      log(`Service berjalan sebagai user ${owner.user}. Pastikan data milik user ini: sudo chown -R ${owner.user}:${owner.group} ${ROOT_DIR}`);
      await writeSudoers(owner).catch((error) => log(`Sudoers restart dilewati: ${error.message}`));
    }
  }
  await systemctl(mode, ['daemon-reload']);
  await systemctl(mode, ['enable', SERVICE_FILE]);
  await systemctl(mode, ['restart', SERVICE_FILE]);
  log(`Service ${SERVICE_FILE} aktif.`);
  log(mode === 'system'
    ? `Cek status: sudo systemctl status ${SERVICE_NAME} --no-pager`
    : `Cek status: systemctl --user status ${SERVICE_NAME} --no-pager`);
  if (mode === 'user') {
    log('Agar user service auto-start setelah reboot tanpa login, jalankan jika diperlukan: sudo loginctl enable-linger $USER');
  }
}

async function main() {
  if (process.platform !== 'linux') fail('Systemd service hanya didukung di Linux.');
  if (!(await commandExists('systemctl'))) fail('systemctl tidak ditemukan. Jalankan bot lewat supervisor lain atau install systemd.');

  const mode = await resolveMode();
  if (action === 'install') {
    await install(mode);
    return;
  }
  if (action === 'status') {
    await systemctl(mode, ['status', SERVICE_FILE, '--no-pager']);
    return;
  }
  if (action === 'logs') {
    const args = mode === 'user'
      ? ['--user', '-u', SERVICE_FILE, '-f']
      : ['-u', SERVICE_FILE, '-f'];
    await run('journalctl', args);
    return;
  }
  if (action === 'restart') {
    await systemctl(mode, ['restart', SERVICE_FILE]);
    return;
  }
  if (action === 'start' || action === 'on') {
    await systemctl(mode, ['start', SERVICE_FILE]);
    log(`Service ${SERVICE_FILE} dinyalakan.`);
    return;
  }
  if (action === 'stop' || action === 'off') {
    await systemctl(mode, ['stop', SERVICE_FILE]);
    log(`Service ${SERVICE_FILE} dimatikan.`);
    return;
  }
  if (action === 'enable') {
    await systemctl(mode, ['enable', SERVICE_FILE]);
    return;
  }
  if (action === 'disable') {
    await systemctl(mode, ['disable', '--now', SERVICE_FILE]);
    return;
  }
  fail('Command service tidak dikenal. Pakai install, status, logs, restart, start/on, stop/off, enable, atau disable.');
}

main().catch((error) => fail(error.message));
