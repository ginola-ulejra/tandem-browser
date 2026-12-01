#!/usr/bin/env node
/**
 * Cross-platform startup launcher for Tandem Browser.
 *
 * This folds the previous npm start shell preflight and Electron spawn helper
 * into one Node entrypoint so startup works from macOS, Windows, and Linux.
 */
const { execFile, spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.join(__dirname, '..');
const apiPort = String(readConfiguredApiPort());
const skipCompile = process.argv.includes('--skip-compile');

function tandemDataDir() {
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA && process.env.APPDATA.trim()
      ? process.env.APPDATA
      : path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, 'Ulejra');
  }
  return path.join(os.homedir(), '.ulejra');
}

function parseApiPort(value) {
  const raw = String(value ?? '').trim();
  if (!/^\d+$/.test(raw)) return null;
  const port = Number(raw);
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null;
}

function readConfiguredApiPort() {
  const envPort = parseApiPort(process.env.TANDEM_API_PORT);
  if (envPort) return envPort;

  const portPath = path.join(tandemDataDir(), 'api-port');
  try {
    if (fs.existsSync(portPath)) {
      const port = parseApiPort(fs.readFileSync(portPath, 'utf-8'));
      if (port) return port;
    }
  } catch {}

  const configPath = path.join(tandemDataDir(), 'config.json');
  try {
    if (fs.existsSync(configPath)) {
      const cfg = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
      const port = parseApiPort(cfg && cfg.general && cfg.general.apiPort);
      if (port) return port;
    }
  } catch {}

  return 8765;
}

function runXattrClear(electronApp) {
  return new Promise((resolve) => {
    execFile('xattr', ['-cr', electronApp], { cwd: root }, (error, stdout, stderr) => {
      resolve({ error, stdout: stdout || '', stderr: stderr || '' });
    });
  });
}

function runLsofPortLookup() {
  return new Promise((resolve) => {
    execFile('lsof', ['-ti', `:${apiPort}`], { cwd: root }, (error, stdout, stderr) => {
      resolve({ error, stdout: stdout || '', stderr: stderr || '' });
    });
  });
}

function runKillPids(pids) {
  return new Promise((resolve) => {
    execFile('kill', ['-9', ...pids], { cwd: root }, (error, stdout, stderr) => {
      resolve({ error, stdout: stdout || '', stderr: stderr || '' });
    });
  });
}

function runPsLookup(pid) {
  return new Promise((resolve) => {
    execFile('ps', ['-p', String(pid), '-o', 'comm=', '-o', 'args='], { cwd: root }, (error, stdout, stderr) => {
      resolve({ error, stdout: stdout || '', stderr: stderr || '' });
    });
  });
}

function runNetstat() {
  return new Promise((resolve) => {
    execFile('netstat.exe', ['-ano'], { cwd: root }, (error, stdout, stderr) => {
      resolve({ error, stdout: stdout || '', stderr: stderr || '' });
    });
  });
}

function runTaskkill(pid) {
  return new Promise((resolve) => {
    execFile('taskkill.exe', ['/PID', pid, '/F'], { cwd: root }, (error, stdout, stderr) => {
      resolve({ error, stdout: stdout || '', stderr: stderr || '' });
    });
  });
}

function runWindowsProcessLookup(pid) {
  return new Promise((resolve) => {
    execFile('wmic.exe', ['process', 'where', `ProcessId=${pid}`, 'get', 'Name,CommandLine', '/FORMAT:LIST'], { cwd: root }, (error, stdout, stderr) => {
      resolve({ error, stdout: stdout || '', stderr: stderr || '' });
    });
  });
}

function runCommand(command, args, label) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: root,
      stdio: 'inherit',
      shell: false
    });

    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(new Error(`${label} exited with code ${code}`));
    });
  });
}

async function runCompile() {
  if (skipCompile) {
    console.log('[start] Skipping compile');
    return;
  }

  const npmCommand = process.platform === 'win32' ? 'cmd.exe' : 'npm';
  const npmArgs = process.platform === 'win32'
    ? ['/d', '/s', '/c', 'npm run compile']
    : ['run', 'compile'];
  console.log('[start] Compiling TypeScript and preload bundle...');
  await runCommand(npmCommand, npmArgs, 'npm run compile');
}

async function clearMacOSQuarantine() {
  if (process.platform !== 'darwin') return;

  const result = await runXattrClear(STOCK_MAC_APP);
  if (!result.error) {
    console.log('[start] Cleared macOS quarantine flags');
  }
}

function runQuiet(command, args) {
  return new Promise((resolve) => {
    execFile(command, args, { cwd: root }, (error, stdout) => {
      resolve({ error, stdout: stdout || '' });
    });
  });
}

const STOCK_MAC_APP = path.join(root, 'node_modules', 'electron', 'dist', 'Electron.app');
const DEV_MAC_DIR = path.join(root, 'node_modules', '.ulejra-dev');
const DEV_MAC_APP = path.join(DEV_MAC_DIR, 'Ulejra.app');
const LSREGISTER = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';

/**
 * `npm start` would run the stock Electron.app from node_modules, which macOS shows as "Electron"
 * with the Electron icon in the Dock, the menu bar and Cmd-Tab. The Dock takes the name from the
 * bundle's folder name, so a renamed Info.plist is not enough: run a clone named Ulejra.app
 * (node_modules/.ulejra-dev, an APFS clone, so no extra disk) with the Ulejra name and
 * build/icon.png. The stock bundle stays untouched for electron-builder and require('electron').
 * Electron's bundle is ad-hoc, linker-signed (Info.plist and resources are not sealed), so the
 * edits keep its signature valid. The clone is rebuilt when the electron version changes.
 * Returns the bundle to launch: the clone, or the stock bundle if the clone cannot be made.
 */
async function prepareMacOSDevApp() {
  const sourceIcon = path.join(root, 'build', 'icon.png');
  const stamp = path.join(DEV_MAC_DIR, 'electron-version');
  let version = '';
  try {
    version = require(path.join(root, 'node_modules', 'electron', 'package.json')).version;
  } catch {}

  try {
    if (fs.existsSync(path.join(DEV_MAC_APP, 'Contents', 'MacOS', 'Electron'))
      && fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf-8') === version) {
      return DEV_MAC_APP;
    }

    fs.rmSync(DEV_MAC_DIR, { recursive: true, force: true });
    fs.mkdirSync(DEV_MAC_DIR, { recursive: true });
    let copied = await runQuiet('cp', ['-cR', STOCK_MAC_APP, DEV_MAC_APP]);
    if (copied.error) copied = await runQuiet('cp', ['-R', STOCK_MAC_APP, DEV_MAC_APP]);
    if (copied.error) throw copied.error;

    const plist = path.join(DEV_MAC_APP, 'Contents', 'Info.plist');
    for (const key of ['CFBundleName', 'CFBundleDisplayName']) {
      const result = await runQuiet('plutil', ['-replace', key, '-string', 'Ulejra', plist]);
      if (result.error) throw result.error;
    }

    const iconFile = (await runQuiet('plutil', ['-extract', 'CFBundleIconFile', 'raw', plist])).stdout.trim() || 'electron.icns';
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'ulejra-icon-'));
    try {
      const iconset = path.join(work, 'icon.iconset');
      fs.mkdirSync(iconset);
      for (const size of [16, 32, 128, 256, 512]) {
        for (const scale of [1, 2]) {
          const px = String(size * scale);
          const name = scale === 1 ? `icon_${size}x${size}.png` : `icon_${size}x${size}@2x.png`;
          const result = await runQuiet('sips', ['-z', px, px, sourceIcon, '--out', path.join(iconset, name)]);
          if (result.error) throw result.error;
        }
      }
      const icns = path.join(work, 'icon.icns');
      const built = await runQuiet('iconutil', ['-c', 'icns', iconset, '-o', icns]);
      if (built.error) throw built.error;
      fs.copyFileSync(icns, path.join(DEV_MAC_APP, 'Contents', 'Resources', iconFile));
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }

    await runXattrClear(DEV_MAC_APP);
    await runQuiet(LSREGISTER, ['-f', DEV_MAC_APP]);
    fs.writeFileSync(stamp, version);
    console.log('[start] Prepared dev app bundle node_modules/.ulejra-dev/Ulejra.app');
    return DEV_MAC_APP;
  } catch (error) {
    console.warn('[start] Could not prepare Ulejra.app, running the stock Electron.app:', error.message);
    fs.rmSync(DEV_MAC_DIR, { recursive: true, force: true });
    return STOCK_MAC_APP;
  }
}

async function killUnixPortProcess() {
  const result = await runLsofPortLookup();
  const pids = result.stdout
    .split(/\r?\n/)
    .map((pid) => pid.trim())
    .filter(Boolean);

  if (pids.length === 0) return;

  const safePids = [];
  const unsafePids = [];
  for (const pid of pids) {
    const info = await runPsLookup(pid);
    const text = info.stdout.toLowerCase();
    if ((text.includes('electron') || text.includes('tandem')) && text.includes(root.toLowerCase())) {
      safePids.push(pid);
    } else {
      unsafePids.push(pid);
    }
  }

  if (unsafePids.length > 0) {
    throw new Error(`Agent API port ${apiPort} is already in use by another process (${unsafePids.join(', ')}). Tandem will not kill it automatically; stop that process or choose another Agent API port in Settings.`);
  }

  if (safePids.length > 0) {
    await runKillPids(safePids);
    console.log(`[start] Killed leftover Tandem process(es) on port ${apiPort}: ${safePids.join(', ')}`);
  }
}

function parseWindowsNetstatPids(output) {
  const pids = new Set();

  for (const line of output.split(/\r?\n/)) {
    const normalized = line.trim().replace(/\s+/g, ' ');
    if (!normalized || !normalized.includes(`:${apiPort}`)) continue;

    const parts = normalized.split(' ');
    const pid = parts[parts.length - 1];
    const state = parts.length >= 4 ? parts[parts.length - 2] : '';
    if (state === 'LISTENING' && /^\d+$/.test(pid)) {
      pids.add(pid);
    }
  }

  return [...pids];
}

async function killWindowsPortProcess() {
  const result = await runNetstat();
  const pids = parseWindowsNetstatPids(result.stdout);

  if (pids.length === 0) return;

  const safePids = [];
  const unsafePids = [];
  for (const pid of pids) {
    const info = await runWindowsProcessLookup(pid);
    const text = info.stdout.toLowerCase();
    if ((text.includes('electron.exe') || text.includes('tandem')) && text.includes(root.toLowerCase())) {
      safePids.push(pid);
    } else {
      unsafePids.push(pid);
    }
  }

  if (unsafePids.length > 0) {
    throw new Error(`Agent API port ${apiPort} is already in use by another process (${unsafePids.join(', ')}). Tandem will not kill it automatically; stop that process or choose another Agent API port in Settings.`);
  }

  for (const pid of safePids) {
    await runTaskkill(pid);
  }
  if (safePids.length > 0) {
    console.log(`[start] Killed leftover Tandem process(es) on port ${apiPort}: ${safePids.join(', ')}`);
  }
}

async function cleanupApiPort() {
  if (process.platform === 'win32') {
    await killWindowsPortProcess();
    return;
  }

  if (process.platform === 'darwin' || process.platform === 'linux') {
    await killUnixPortProcess();
  }
}

function clearServiceWorkerScriptCache() {
  try {
    const swCacheDir = path.join(
      os.homedir(),
      'Library',
      'Application Support',
      'Ulejra',
      'Partitions',
      'tandem',
      'Service Worker',
      'ScriptCache'
    );
    const extDir = path.join(tandemDataDir(), 'extensions');
    if (!fs.existsSync(swCacheDir) || !fs.existsSync(extDir)) return;

    const cacheFiles = fs.readdirSync(swCacheDir).filter((file) => file !== 'index-dir');
    let cleared = 0;
    for (const file of cacheFiles) {
      try {
        fs.unlinkSync(path.join(swCacheDir, file));
        cleared++;
      } catch {}
    }

    if (cleared > 0) {
      console.log(`[start] Cleared ${cleared} SW bytecode cache file(s)`);
    }
  } catch {}
}

function electronExecutablePath(macApp) {
  if (process.platform === 'darwin') {
    return path.join(macApp || STOCK_MAC_APP, 'Contents', 'MacOS', 'Electron');
  }

  if (process.platform === 'win32') {
    return path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
  }

  return path.join(root, 'node_modules', 'electron', 'dist', 'electron');
}

function startElectron(macApp) {
  const cleanEnv = { ...process.env };
  delete cleanEnv.ELECTRON_RUN_AS_NODE;
  delete cleanEnv.ATOM_SHELL_INTERNAL_RUN_AS_NODE;

  console.log('[start] Starting Tandem Browser...');
  const child = spawn(electronExecutablePath(macApp), ['.'], {
    stdio: 'inherit',
    cwd: root,
    env: cleanEnv,
    shell: false
  });

  child.on('error', (error) => {
    console.error('[start] Failed to start:', error);
    process.exit(1);
  });

  child.on('close', (code) => {
    process.exit(code || 0);
  });

  process.on('SIGINT', () => child.kill('SIGINT'));
  process.on('SIGTERM', () => child.kill('SIGTERM'));
}

async function main() {
  await runCompile();
  await clearMacOSQuarantine();
  await cleanupApiPort();
  clearServiceWorkerScriptCache();
  const macApp = process.platform === 'darwin' ? await prepareMacOSDevApp() : undefined;
  startElectron(macApp);
}

main().catch((error) => {
  console.error('[start] Startup failed:', error);
  process.exit(1);
});
