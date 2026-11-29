// Makes the LAN HTTPS certificate: certs/lan.pem and certs/lan-key.pem (gitignored), signed by
// this machine's mkcert CA and valid for localhost, 127.0.0.1, ::1, this PC's name and its LAN
// addresses. Chrome installs the app (Add to home screen as an app) only from a secure origin,
// so the tablet needs https. A device that already trusts this
// mkcert CA trusts this app too. Run it again (pnpm cert) when the LAN address changes,
// then restart pnpm dev / pnpm start.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { hostname, networkInterfaces } from 'node:os';
import { join, resolve } from 'node:path';
import console from 'node:console';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';

const certs = resolve(fileURLToPath(new URL('..', import.meta.url)), 'certs');

function findMkcert() {
  try {
    execFileSync('mkcert', ['-version'], { stdio: 'pipe' });
    return 'mkcert';
  } catch {
    // A winget install is not on PATH until a new login.
  }
  const packages = join(process.env.LOCALAPPDATA ?? '', 'Microsoft', 'WinGet', 'Packages');
  for (const dir of existsSync(packages) ? readdirSync(packages) : []) {
    const exe = join(packages, dir, 'mkcert.exe');
    if (/mkcert/i.test(dir) && existsSync(exe)) return exe;
  }
  throw new Error('mkcert was not found. Install it with: winget install FiloSottile.mkcert');
}

// IPv4 addresses of real adapters (not WSL/Hyper-V/VM switches).
const lanIps = Object.entries(networkInterfaces())
  .filter(([name]) => !/loopback|vethernet|vmware|virtualbox|hyper-v|wsl/i.test(name))
  .flatMap(([, addresses]) => addresses ?? [])
  .filter((address) => address.family === 'IPv4' && !address.internal)
  .map((address) => address.address);

const mkcert = findMkcert();
const caRoot = execFileSync(mkcert, ['-CAROOT'], { encoding: 'utf8' }).trim();
if (!existsSync(join(caRoot, 'rootCA.pem'))) {
  console.error(`mkcert has no CA yet. Create and trust it once with: "${mkcert}" -install`);
  process.exit(1);
}
const names = ['localhost', '127.0.0.1', '::1', hostname().toLowerCase(), ...lanIps];
mkdirSync(certs, { recursive: true });
execFileSync(
  mkcert,
  ['-cert-file', join(certs, 'lan.pem'), '-key-file', join(certs, 'lan-key.pem'), ...names],
  { stdio: 'inherit' },
);
console.log(`\nCertificate for: ${names.join(', ')}`);
console.log('Restart pnpm dev (or pnpm start) to serve https.');
console.log(`Other devices must trust the mkcert root CA once: ${join(caRoot, 'rootCA.pem')}`);
