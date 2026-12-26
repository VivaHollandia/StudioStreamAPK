import fs from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';

const outFile = path.resolve(process.cwd(), 'dist-server', 'server.cjs');
fs.mkdirSync(path.dirname(outFile), { recursive: true });

await build({
  entryPoints: [path.resolve(process.cwd(), 'server.ts')],
  outfile: outFile,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  sourcemap: false,
  external: ['vite', 'esbuild', 'electron', 'ffmpeg-static', 'ffprobe-static'],
  logLevel: 'info',
});

const workerSrc = path.resolve(
  process.cwd(),
  'node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs'
);
const workerDest = path.resolve(path.dirname(outFile), 'pdf.worker.mjs');
if (fs.existsSync(workerSrc)) {
  fs.copyFileSync(workerSrc, workerDest);
  console.log(`Copied PDF.js worker to desktop server bundle: ${workerDest}`);
}

console.log(`Built standalone desktop backend bundle: ${outFile}`);
