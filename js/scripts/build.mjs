// Builds dist/esm and dist/cjs (with type declarations) from the same sources.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');
rmSync(join(root, 'dist'), { recursive: true, force: true });
execFileSync(process.execPath, [tsc, '-p', root], { stdio: 'inherit' });
// tsc picks the module format from the nearest package.json: build CJS from a copy marked commonjs.
const work = join(root, '.build-cjs');
rmSync(work, { recursive: true, force: true });
mkdirSync(work);
cpSync(join(root, 'src'), join(work, 'src'), { recursive: true });
writeFileSync(join(work, 'package.json'), '{"type":"commonjs"}\n');
cpSync(join(root, 'tsconfig.json'), join(work, 'tsconfig.json'));
execFileSync(process.execPath, [tsc, '-p', work, '--outDir', join(root, 'dist/cjs')], { stdio: 'inherit' });
rmSync(work, { recursive: true, force: true });
writeFileSync(join(root, 'dist/cjs/package.json'), '{"type":"commonjs"}\n');
