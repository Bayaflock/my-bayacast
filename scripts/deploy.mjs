// Fills the database, then puts BayaCast online. A database that was made seconds ago
// can be unknown to Cloudflare for a moment (code 7404), so only that error is tried again.
import { spawnSync } from 'node:child_process';
const wait = Number(process.env.DEPLOY_WAIT_MS ?? 10_000), shell = process.platform === 'win32';
for (let i = 1; ; i++) {
  const r = spawnSync('wrangler', ['d1', 'migrations', 'apply', 'DB', '--remote'], { encoding: 'utf8', shell, stdio: ['ignore', 'pipe', 'pipe'] });
  const text = (r.stdout ?? '') + (r.stderr ?? '');
  process.stdout.write(text);
  if (r.status === 0) break;
  if (!text.includes('7404')) process.exit(r.status || 1);
  if (i === 12) { console.error('Cloudflare still does not find the database. Look under Storage & databases, D1, if "bayacast" is there, and compare its ID with database_id in wrangler.jsonc.'); process.exit(1); }
  console.log(`The new database is not ready yet. Trying again in ${wait / 1000} seconds (${i} of 11).`);
  await new Promise((f) => setTimeout(f, wait));
}
process.exit(spawnSync('wrangler', ['deploy'], { stdio: 'inherit', shell }).status ?? 1);
