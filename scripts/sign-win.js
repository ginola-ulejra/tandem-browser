/**
 * Signs Windows executables with Ulejra's SSL.com code-signing certificate (eSigner cloud key),
 * from macOS, through jsign (`brew install jsign`). electron-builder calls this for every file it
 * signs: Ulejra.exe, the bundled .exe files, the NSIS uninstaller, installer and portable exe.
 *
 * Credentials come from the macOS Keychain (service "ulejra-esigner"), or from the environment:
 *   username      ULEJRA_ESIGNER_USERNAME       SSL.com account username
 *   password      ULEJRA_ESIGNER_PASSWORD       SSL.com account password
 *   credential-id ULEJRA_ESIGNER_CREDENTIAL_ID  eSigner credential ID of the code-signing order
 *   totp-secret   ULEJRA_ESIGNER_TOTP_SECRET    eSigner TOTP secret (base64), not a 6-digit code
 * Store one in the Keychain with:
 *   security add-generic-password -U -s ulejra-esigner -a <name> -w
 *
 * Without credentials the build stays unsigned and says so. ULEJRA_REQUIRE_SIGNING=1 turns that
 * into a failure, for release builds.
 *
 * jsign: JSIGN (a command or a .jar), else `jsign` on PATH, else ~/tools/jsign/jsign-7.6.jar
 * (https://github.com/ebourg/jsign/releases), run with the installed Java.
 */
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SERVICE = 'ulejra-esigner';
const TIMESTAMP_URL = 'http://ts.ssl.com';
const PUBLISHER_URL = 'https://ulejra.org';

const FIELDS = {
  username: 'ULEJRA_ESIGNER_USERNAME',
  password: 'ULEJRA_ESIGNER_PASSWORD',
  'credential-id': 'ULEJRA_ESIGNER_CREDENTIAL_ID',
  'totp-secret': 'ULEJRA_ESIGNER_TOTP_SECRET',
};

function fromKeychain(account) {
  if (process.platform !== 'darwin') return undefined;
  try {
    return execFileSync('security', ['find-generic-password', '-s', SERVICE, '-a', account, '-w'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).replace(/\n$/, '');
  } catch {
    return undefined;
  }
}

let cached;
function credentials() {
  if (cached !== undefined) return cached;
  const found = {};
  for (const [account, envName] of Object.entries(FIELDS)) {
    const value = process.env[envName] || fromKeychain(account);
    if (value) found[account] = value;
  }
  const missing = Object.keys(FIELDS).filter((name) => !found[name]);
  if (missing.length === Object.keys(FIELDS).length) {
    cached = null;
  } else if (missing.length > 0) {
    throw new Error(`Windows signing: eSigner ${missing.join(', ')} missing (Keychain service "${SERVICE}" or ${missing.map((m) => FIELDS[m]).join(', ')})`);
  } else {
    cached = found;
  }
  return cached;
}

function jsignCommand() {
  const candidates = [process.env.JSIGN, 'jsign', path.join(os.homedir(), 'tools', 'jsign', 'jsign-7.6.jar')].filter(Boolean);
  for (const candidate of candidates) {
    if (candidate.endsWith('.jar')) {
      if (fs.existsSync(candidate)) return ['java', ['-jar', candidate]];
      continue;
    }
    if (candidate.includes(path.sep)) {
      if (fs.existsSync(candidate)) return [candidate, []];
      continue;
    }
    try {
      execFileSync('which', [candidate], { stdio: 'ignore' });
      return [candidate, []];
    } catch {
      // not on PATH
    }
  }
  throw new Error('Windows signing: jsign not found (brew install jsign, or put jsign-7.6.jar in ~/tools/jsign, or set JSIGN)');
}

let warned = false;

module.exports = async function sign(configuration) {
  const creds = credentials();
  if (!creds) {
    if (process.env.ULEJRA_REQUIRE_SIGNING === '1') {
      throw new Error(`Windows signing required but no eSigner credentials (Keychain service "${SERVICE}")`);
    }
    if (!warned) {
      console.warn(`  ⚠ Windows executables are NOT signed: no eSigner credentials in Keychain service "${SERVICE}". SmartScreen will show "Unknown publisher".`);
      warned = true;
    }
    return;
  }
  // One SHA-256 signature per file; electron-builder only asks for sha256 (signingHashAlgorithms).
  if (configuration.hash && configuration.hash !== 'sha256') return;

  // Secrets reach jsign through its environment (env:NAME), never on the command line.
  const [command, prefix] = jsignCommand();
  const args = [
    ...prefix,
    '--storetype', 'ESIGNER',
    '--storepass', 'env:ULEJRA_JSIGN_STOREPASS',
    '--alias', creds['credential-id'],
    '--keypass', 'env:ULEJRA_JSIGN_KEYPASS',
    '--alg', 'SHA-256',
    '--tsaurl', TIMESTAMP_URL,
    '--tsmode', 'RFC3161',
    '--tsretries', '3',
    '--name', configuration.name || 'Ulejra',
    '--url', PUBLISHER_URL,
    configuration.path,
  ];

  console.log(`  • signing (eSigner) ${configuration.path}`);
  execFileSync(command, args, {
    stdio: ['ignore', 'inherit', 'inherit'],
    env: {
      ...process.env,
      ULEJRA_JSIGN_STOREPASS: `${creds.username}|${creds.password}`,
      ULEJRA_JSIGN_KEYPASS: creds['totp-secret'],
    },
  });
};
