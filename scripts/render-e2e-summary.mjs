import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const extRoot = path.resolve(__dirname, '..');
const screenshotsDir = path.join(extRoot, 'e2e-screenshots');
const manifestPath = path.join(screenshotsDir, 'manifest.json');

function argValue(flag) {
  const idx = process.argv.indexOf(flag);
  if (idx === -1) return null;
  return process.argv[idx + 1] ?? null;
}

const baseUrl = (argValue('--base-url') ?? '').replace(/\/+$/, '');
const commitSha = (argValue('--commit') ?? '').slice(0, 7);
const runUrl = argValue('--run-url') ?? '';
const outFile = argValue('--out');
const marker = '<!-- 23verify-e2e-screenshots -->';

if (!fs.existsSync(manifestPath)) {
  console.error(`Missing ${manifestPath}. Run npm run test:e2e first.`);
  process.exit(1);
}

const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const steps = Array.isArray(manifest.steps) ? manifest.steps : [];

const lines = [
  marker,
  '## E2E Visual Verification — 23Verify™ PSA Side Panel',
  '',
  `Real headless Chromium MV3 extension run (${steps.length} verified checkpoints at \`${manifest.viewport}\`${commitSha ? `, commit \`${commitSha}\`` : ''}).${runUrl ? ` [View CI run & downloadable gallery artifact](${runUrl})` : ''}`,
  '',
];

if (baseUrl) {
  lines.push('| Step | Screenshot | Step | Screenshot |');
  lines.push('| :--- | :---: | :--- | :---: |');
  const cacheBust = commitSha ? `?v=${commitSha}` : '';
  for (let i = 0; i < steps.length; i += 2) {
    const left = steps[i];
    const right = steps[i + 1];

    const renderCell = (step) => {
      if (!step) return ' | ';
      const imgUrl = `${baseUrl}/${encodeURIComponent(step.file)}${cacheBust}`;
      const label = `**${String(step.index).padStart(2, '0')}. ${step.title}**<br/><sub>${step.verified}</sub>`;
      const img = `<a href="${imgUrl}"><img src="${imgUrl}" alt="${step.title}" width="240" /></a>`;
      return `${label} | ${img}`;
    };

    lines.push(`| ${renderCell(left)} | ${renderCell(right)} |`);
  }
} else {
  lines.push('| # | Checkpoint | What Was Verified | File |');
  lines.push('| :-: | :--- | :--- | :--- |');
  for (const step of steps) {
    lines.push(
      `| ${String(step.index).padStart(2, '0')} | **${step.title}** | ${step.verified} | \`${step.file}\` |`,
    );
  }
  lines.push(
    '',
    '_Download the `e2e-visual-screenshots` artifact and open `index.html` to browse all screenshots._',
  );
}

const markdown = `${lines.join('\n')}\n`;

if (outFile) {
  fs.writeFileSync(outFile, markdown, 'utf8');
} else {
  process.stdout.write(markdown);
}
