import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';

const outDir = path.resolve(process.cwd(), 'dist-server');
fs.mkdirSync(outDir, { recursive: true });

await build({
  entryPoints: [path.resolve(process.cwd(), 'server.ts')],
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  outfile: path.join(outDir, 'server.mjs'),
  // Keep runtime dependencies external so PGlite WASM/data files and native modules resolve cleanly
  external: [
    '@electric-sql/pglite',
    '@google/genai',
    'dotenv',
    'express',
    'imapflow',
    'mailparser',
    'nodemailer',
    'vite',
    'zod',
  ],
  logLevel: 'info',
});

console.log('Server bundled to dist-server/server.mjs');
