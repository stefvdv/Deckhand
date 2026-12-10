/* Deckhand on Cloudflare: gathers the site into dist/ (what Cloudflare
   publishes). Every file in the repository root goes, except the ones that
   only matter for building, testing or Netlify. Folders stay out: the
   server code is built apart, scripts and workflows are not part of the site. */
import { readdirSync, statSync, mkdirSync, copyFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const SKIP = new Set([
  'netlify.toml', '_redirects', 'package.json', 'package-lock.json', 'wrangler.jsonc',
  'deckhand-check.js', 'CLAUDE.md', 'UPDATE-STEPS-AND-FORMAT-GUIDE.txt',
  'bun.lock', 'bun.lockb', 'yarn.lock', 'pnpm-lock.yaml'
]);
const out = 'dist';
rmSync(out, { recursive: true, force: true });
mkdirSync(out);
let n = 0;
for(const f of readdirSync('.')){
  if(f.startsWith('.') || SKIP.has(f)) continue;
  if(!statSync(f).isFile()) continue;
  copyFileSync(f, join(out, f)); n++;
}
console.log(`cf-dist: ${n} files in ${out}/`);
