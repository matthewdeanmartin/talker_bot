import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/**
 * Renders worker/wrangler.<env>.local.toml (ignored by git) from the checked-in
 * wrangler.toml and your private worker/deploy.local.json:
 *   { "staging": { "database_id": "...", "live": "off", "mcp_clients": [] } }
 */
export function render(toml, name, mine) {
  if (!/^[0-9a-f-]{36}$/.test(mine?.database_id ?? '') || /^[0-]+$/.test(mine.database_id))
    throw new Error(`Set ${name}.database_id in worker/deploy.local.json (make setup).`);
  const live = mine.live ?? 'off';
  if (!['off', 'on'].includes(live)) throw new Error(`${name}.live must be "off" or "on".`);
  const start = name === 'staging' ? toml.indexOf('\n[env.staging]\n') : 0;
  const end = name === 'staging' ? toml.length : toml.indexOf('\n[env.staging]\n');
  const swap = (text, from, to) => {
    if (text.split(from).length !== 2) throw new Error('wrangler.toml changed: ' + from);
    return text.replace(from, () => to);
  };
  let part = toml.slice(start, end);
  part = swap(part, '00000000-0000-0000-0000-000000000000', mine.database_id);
  part = swap(part, 'LIVE = "off"', `LIVE = "${live}"`);
  part = swap(
    part,
    'MCP_CLIENTS = "[]"',
    'MCP_CLIENTS = ' + JSON.stringify(JSON.stringify(mine.mcp_clients ?? [])),
  );
  return toml.slice(0, start) + part + toml.slice(end);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const name = process.argv[2] === 'staging' ? 'staging' : 'production';
  const file = 'worker/deploy.local.json';
  const all = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  try {
    const out = render(readFileSync('worker/wrangler.toml', 'utf8'), name, all[name]);
    writeFileSync(`worker/wrangler.${name}.local.toml`, out);
    console.log(`Rendered ${name} with LIVE=${all[name].live ?? 'off'}`);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
