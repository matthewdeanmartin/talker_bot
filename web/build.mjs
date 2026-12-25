import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { compileUswds } from '../owner-ui/uswds.mjs';

/** Builds the product site into web/dist. Copy lives in web/content. */
const directory = (value) => {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.search || url.hash || !url.pathname.endsWith('/'))
    throw new Error('Expected an https address ending with /');
  return url;
};
export const base = directory(
  process.env.PUBLIC_URL || 'https://matthewdeanmartin.github.io/talker_bot/',
);
export const repo = directory(
  (process.env.REPO_URL || 'https://github.com/matthewdeanmartin/talker_bot') + '/',
).href.slice(0, -1);

const json = (path) => JSON.parse(readFileSync(path, 'utf8'));
const esc = (value) => {
  if (typeof value !== 'string' || value.trim() === '') throw new Error('Missing copy');
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
};
const site = json('web/content/site.json');
const pages = site.pages.map((slug) => ({ slug, ...json(`web/content/${slug}.json`) }));
const servers = Object.entries(json('worker/src/policy/servers.json'));

const root = base.pathname;
/** "@path" is a file in the repository. Anything else is relative to the site. */
const target = (link) =>
  link.startsWith('@') ? `${repo}/blob/main/${link.slice(1)}` : root + link;
const urlOf = (page) => base.href + (page ? page.slug + '/' : '');
const link = ([text, to]) => `<a class="usa-link" href="${esc(target(to))}">${esc(text)}</a>`;
const logo = `<a class="logo" href="${root}"><img src="${root}mark.svg" alt="" width="36" height="36">${esc(site.name)}</a>`;

/** Servers you can join come first. */
const usable = (s) => Number(s.signups !== 'closed' && !s.unsupported);
function rows(group) {
  return servers
    .filter(([, s]) => s.group === group)
    .sort(([, a], [, b]) => usable(b) - usable(a) || (b.active ?? 0) - (a.active ?? 0));
}
/** The reviewer's summary, or the rule itself. */
const saying = (s) => s.note || s.clauses.map((c) => `“${c.quote}”`).join(' ');

function serverTables() {
  const head = site.serverColumns.map((c) => `<th scope="col">${esc(c)}</th>`).join('');
  return (
    `<p>${esc(site.serversNote)}</p>` +
    site.serverGroups
      .map(
        ([group, title, intro]) =>
          `<h2 id="${group}">${esc(title)}</h2><p>${esc(intro)}</p>
<div class="table" role="region" aria-labelledby="${group}" tabindex="0"><table class="usa-table"><thead><tr>${head}</tr></thead><tbody>${rows(
            group,
          )
            .map(
              ([name, s]) =>
                `<tr><th scope="row"><a class="usa-link" href="https://${esc(name)}/about">${esc(name)}</a>${s.lang === 'en' ? '' : ` (${esc(s.lang)})`}</th><td>${(s.active ?? 0).toLocaleString('en-US')}</td><td>${s.signups === 'closed' ? '<span class="usa-tag closed">closed</span>' : esc(s.signups)}</td><td>${esc(saying(s))}</td><td class="date">${esc(s.checked)}</td></tr>`,
            )
            .join('')}</tbody></table></div>`,
      )
      .join('')
  );
}

function home() {
  const bubble = ([kind, text, label]) =>
    `<li class="${esc(kind)}">${esc(text)}${label ? `<small>${esc(label)}</small>` : ''}</li>`;
  return `<section class="hero"><div class="wrap"><div><h1>${esc(site.headline)}</h1><p class="lead">${esc(site.lede)}</p>
<div class="actions"><a class="usa-button usa-button--accent-cool usa-button--big" href="${root}demo/">${esc(site.primary)}</a><a class="usa-button usa-button--outline usa-button--inverse usa-button--big" href="${root}self-hosting/">${esc(site.secondary)}</a></div></div>
<ul class="chat" aria-label="${esc(site.chatLabel)}">${site.chat.map(bubble).join('')}</ul></div></section>
<section class="wrap"><h2>${esc(site.rulesTitle)}</h2><p class="lead">${esc(site.rulesIntro)}</p>
<div class="points">${site.rules.map(([t, p]) => `<div><h3>${esc(t)}</h3><p>${esc(p)}</p></div>`).join('')}</div></section>
<section class="tint"><div class="wrap"><h2>${esc(site.demoTitle)}</h2><p class="lead">${esc(site.demoIntro)}</p><div class="actions"><a class="usa-button usa-button--big" href="${root}demo/">${esc(site.primary)}</a></div></div></section>
<section class="wrap"><h2>${esc(site.stepsTitle)}</h2><ol class="usa-process-list">${site.steps.map(([t, p]) => `<li class="usa-process-list__item"><h3 class="usa-process-list__heading">${esc(t)}</h3><p>${esc(p)}</p></li>`).join('')}</ol></section>
<section class="wrap" id="questions"><h2>${esc(site.faqTitle)}</h2>${site.faq.map(([q, a]) => `<details><summary>${esc(q)}</summary><p>${esc(a)}</p></details>`).join('')}</section>`;
}
function article(page) {
  const part = ([heading, copy]) =>
    `<h2>${esc(heading)}</h2>` +
    (Array.isArray(copy)
      ? `<ul>${copy.map((item) => `<li>${esc(item)}</li>`).join('')}</ul>`
      : `<p>${esc(copy)}</p>`);
  return `<section class="wrap${page.servers ? '' : ' article'}"><h1>${esc(page.heading)}</h1><p class="lead">${esc(page.description)}</p>${page.servers ? serverTables() : ''}${page.sections.map(part).join('')}<p class="actions">${page.links.map(link).join('')}</p></section>`;
}

export function render(page) {
  const title = page ? `${page.heading} | ${site.name}` : site.title;
  const description = page?.description ?? site.description;
  const data = {
    '@context': 'https://schema.org',
    ...(page
      ? { '@type': 'TechArticle', headline: page.heading }
      : { '@type': 'SoftwareSourceCode', name: site.name, codeRepository: repo }),
    description,
    url: urlOf(page),
  };
  const nav = pages
    .map(
      (p) =>
        `<a href="${root}${p.slug}/"${p === page ? ' aria-current="page"' : ''}>${esc(p.nav)}</a>`,
    )
    .join('');
  const others = pages.filter((p) => p !== page);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><meta name="description" content="${esc(description)}"><link rel="canonical" href="${urlOf(page)}">
<meta property="og:type" content="website"><meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(description)}"><meta property="og:url" content="${urlOf(page)}">
<link rel="icon" href="${root}mark.svg"><link rel="stylesheet" href="${root}site.css"><link rel="alternate" type="text/plain" href="${root}llms.txt">
<script type="application/ld+json">${JSON.stringify(data).replaceAll('<', '\\u003c')}</script></head>
<body><a class="usa-skipnav" href="#main">Skip to main content</a>
<header><div class="wrap">${logo}<nav aria-label="Main"><a href="${root}demo/">Demo</a>${nav}<a href="${repo}">GitHub</a></nav></div></header>
<main id="main">${page ? article(page) : home()}
<section class="tint more"><div class="wrap"><h2>${esc(site.moreTitle)}</h2>${others.map((p) => `<a class="usa-link" href="${root}${p.slug}/">${esc(p.heading)}</a>`).join('')}</div></section></main>
<footer><div class="wrap">${logo}<span>${esc(site.foot)}</span><a class="usa-link" href="${repo}/blob/main/LICENSE">MIT license</a></div></footer></body></html>
`;
}

/** The same copy for AI agents, without markup. */
function plain() {
  const lines = [`# ${site.name}`, '', `> ${site.description}`, ''];
  lines.push(...site.rules.map(([t, p]) => `- ${t}: ${p}`), '');
  for (const p of pages) {
    lines.push(`## ${p.heading}`, '', urlOf(p), '', p.description, '');
    for (const [heading, copy] of p.sections)
      lines.push(`### ${heading}`, '', ...[copy].flat(), '');
    if (p.servers)
      for (const [group, title] of site.serverGroups)
        lines.push(
          `### ${title}`,
          '',
          ...rows(group).map(([n, s]) => `- ${n} (${s.signups}, ${s.checked}): ${saying(s)}`),
          '',
        );
  }
  return lines.join('\n');
}

export function build(dir) {
  mkdirSync(dir, { recursive: true });
  const all = [undefined, ...pages];
  for (const page of all) {
    const folder = page ? `${dir}/${page.slug}` : dir;
    mkdirSync(folder, { recursive: true });
    writeFileSync(folder + '/index.html', render(page));
  }
  copyFileSync('web/mark.svg', dir + '/mark.svg');
  writeFileSync(dir + '/site.css', compileUswds('web/site.scss'));
  writeFileSync(dir + '/llms.txt', plain());
  writeFileSync(dir + '/.nojekyll', '');
  const urls = [...all.map(urlOf), base.href + 'demo/'];
  writeFileSync(
    dir + '/sitemap.xml',
    '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
      urls.map((u) => `  <url><loc>${u}</loc></url>\n`).join('') +
      '</urlset>\n',
  );
  return urls;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  rmSync('web/dist', { recursive: true, force: true });
  console.log(`${build('web/dist').length - 1} pages built for ${base.href}`);
}
