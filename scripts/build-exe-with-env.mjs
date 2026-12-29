import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = process.cwd();
const envPath = path.join(root, '.env');
const baseConfigPath = path.join(root, 'electron-builder.json');

if (!fs.existsSync(envPath)) {
  console.error('Error: Local .env file not found in project root.');
  process.exit(1);
}

console.warn(
  '\n[PRIVATE BUILD] Bundling your local .env into the Windows .exe.\n' +
    'Do NOT share or publish this .exe—anyone can extract .env from it.\n'
);

const baseConfig = JSON.parse(fs.readFileSync(baseConfigPath, 'utf8'));
const privateConfig = {
  ...baseConfig,
  extraResources: [
    ...(Array.isArray(baseConfig.extraResources) ? baseConfig.extraResources : []),
    { from: envPath, to: '.env' },
  ],
};

const tempConfigPath = path.join(os.tmpdir(), `sales-agent-builder-private-${Date.now()}.json`);
fs.writeFileSync(tempConfigPath, JSON.stringify(privateConfig, null, 2), 'utf8');

try {
  const isWin = process.platform === 'win32';
  const configArg = isWin ? `"${tempConfigPath}"` : tempConfigPath;
  const result = spawnSync(
    isWin ? 'npx.cmd' : 'npx',
    ['--yes', 'electron-builder', '--config', configArg, '--win'],
    { stdio: 'inherit', shell: isWin }
  );
  process.exit(result.status ?? 1);
} finally {
  fs.rmSync(tempConfigPath, { force: true });
}
