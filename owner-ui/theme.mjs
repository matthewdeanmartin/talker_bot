import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { compileUswds } from './uswds.mjs';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const revision = git('rev-parse', 'HEAD');
const modified = Boolean(git('status', '--porcelain', '--', '.'));
mkdirSync('.generated', { recursive: true });
writeFileSync('.generated/theme.css', compileUswds('src/theme.scss'));
writeFileSync(
  '.generated/build.ts',
  'export const build = ' + JSON.stringify({ revision, modified }) + ';\n',
);
