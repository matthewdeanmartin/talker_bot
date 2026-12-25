import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { compile } from 'sass';

const root = fileURLToPath(new URL('node_modules/@uswds/uswds', import.meta.url));

/** Compiles a stylesheet with USWDS, and embeds its icons so no extra files are served. */
export function compileUswds(entry) {
  const { css } = compile(entry, {
    loadPaths: [root + '/packages'],
    quietDeps: true,
    style: 'compressed',
  });
  // USWDS uses the same icon for a background and its high-contrast mask.
  const icons = new Map();
  const local = css.replace(/url\(["']?\/uswds\/([\w./-]+\.svg)["']?\)/g, (_, path) => {
    const data = readFileSync(root + '/dist/img/' + path).toString('base64');
    if (!icons.has(data)) icons.set(data, '--tb-icon-' + icons.size);
    return 'var(' + icons.get(data) + ')';
  });
  if (/url\(["']?\/uswds/.test(local)) throw new Error('Unbundled USWDS image');
  const definitions = Array.from(
    icons,
    ([data, name]) => name + ':url("data:image/svg+xml;base64,' + data + '")',
  ).join(';');
  return local + '\n:root{' + definitions + '}\n';
}
