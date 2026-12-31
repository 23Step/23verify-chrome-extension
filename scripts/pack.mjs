import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const extRoot = path.resolve(__dirname, '..');
const distDir = path.join(extRoot, 'dist');
const storeStageDir = path.join(extRoot, 'dist-store');
const zipOutDir = path.join(extRoot, 'dist-zip');
const keepDevOrigins = process.argv.includes('--keep-dev-origins');

if (!fs.existsSync(distDir)) {
  throw new Error('dist/ not found. Run npm run build first.');
}

const manifest = JSON.parse(fs.readFileSync(path.join(extRoot, 'manifest.json'), 'utf8'));
const pkg = JSON.parse(fs.readFileSync(path.join(extRoot, 'package.json'), 'utf8'));

if (manifest.version !== pkg.version) {
  throw new Error(
    `Version mismatch: manifest.json (${manifest.version}) !== package.json (${pkg.version})`,
  );
}

const zipSuffix = keepDevOrigins ? '-dev' : '';
const zipName = `23verify-chrome-extension-v${manifest.version}${zipSuffix}.zip`;
const zipFile = path.join(zipOutDir, zipName);
const shaFile = `${zipFile}.sha256`;

function copyCleanRecursive(srcDir, targetDir) {
  fs.mkdirSync(targetDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.name === '.DS_Store' || entry.name === 'Thumbs.db') continue;
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(targetDir, entry.name);
    if (entry.isDirectory()) {
      copyCleanRecursive(srcPath, dstPath);
    } else {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

fs.rmSync(storeStageDir, { recursive: true, force: true });
copyCleanRecursive(distDir, storeStageDir);

if (!keepDevOrigins) {
  const storeManifestPath = path.join(storeStageDir, 'manifest.json');
  const storeManifest = JSON.parse(fs.readFileSync(storeManifestPath, 'utf8'));
  const filteredOptional = (storeManifest.optional_host_permissions ?? []).filter(
    (origin) =>
      !origin.includes('localhost') &&
      !origin.includes('127.0.0.1') &&
      !origin.includes('dev-verify.splitspace.com.au') &&
      !origin.includes('splitspace.com.au'),
  );
  if (filteredOptional.length > 0) {
    storeManifest.optional_host_permissions = filteredOptional;
  } else {
    delete storeManifest.optional_host_permissions;
  }
  fs.writeFileSync(storeManifestPath, `${JSON.stringify(storeManifest, null, 2)}\n`, 'utf8');
}

fs.mkdirSync(zipOutDir, { recursive: true });
fs.rmSync(zipFile, { force: true });
fs.rmSync(shaFile, { force: true });

execFileSync('zip', ['-r', '-q', '-X', zipFile, '.', '-x', '*.DS_Store', '*/.DS_Store'], {
  cwd: storeStageDir,
  stdio: 'inherit',
});

const sha256 = crypto.createHash('sha256').update(fs.readFileSync(zipFile)).digest('hex');
fs.writeFileSync(shaFile, `${sha256}  ${zipName}\n`, 'utf8');

fs.rmSync(storeStageDir, { recursive: true, force: true });
console.log(`Packaged Chrome Web Store / Edge Add-ons zip: ${zipFile}`);
console.log(`SHA-256: ${sha256}`);
