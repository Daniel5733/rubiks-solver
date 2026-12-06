// Dev tool: run main.ts on a set (a directory holding input/ and reference/ as the kit's practice/), time it, score
// it with the kit's scorer, and print each cube's length against its scramble length L.
//   node tools/eval.mjs <kit dir> <set dir> [extra env as K=V ...]
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const [kit, set, ...envs] = process.argv.slice(2);
const out = mkdtempSync(join(tmpdir(), 'rubik-out-'));
const scores = mkdtempSync(join(tmpdir(), 'rubik-scores-'));
const env = { ...process.env, MAKEFUN_INPUT_DIR: join(set, 'input'), MAKEFUN_OUTPUT_DIR: out };
for (const e of envs) { const i = e.indexOf('='); env[e.slice(0, i)] = e.slice(i + 1); }
const t0 = performance.now();
execFileSync(process.execPath, [resolve('main.ts')], { env, stdio: ['ignore', 'inherit', 'inherit'] });
const secs = (performance.now() - t0) / 1000;
execFileSync(process.execPath, [join(kit, 'program/scorer/score.ts')], {
  env: { ...process.env, MAKEFUN_OUTPUT_DIR: out, MAKEFUN_REFERENCE_DIR: join(set, 'reference'), MAKEFUN_SCORES_DIR: scores },
  stdio: 'inherit',
});
const manifest = JSON.parse(readFileSync(join(set, 'reference/manifest.json'), 'utf8'));
const sc = JSON.parse(readFileSync(join(scores, 'scores.json'), 'utf8'));
let line = '';
for (const inst of manifest.instances) {
  const n = readFileSync(join(out, inst.id, 'solution.txt'), 'utf8').trim().split(/\s+/).filter(Boolean).length;
  line += ` ${inst.id}:${n}/${inst.key.L}`;
}
console.log(`score=${sc.score} passed=${sc.passed} time=${secs.toFixed(1)}s${line}`);
