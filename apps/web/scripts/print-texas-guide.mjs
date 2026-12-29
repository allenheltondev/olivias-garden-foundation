// Run from apps/web with node scripts/print-texas-guide.mjs after editing the checklist.
import { chromium } from '@playwright/test';
import { mkdir, readFile } from 'node:fs/promises';
import guide from '../src/site/texas-garden.json' with { type: 'json' };

const design = '../../docs/design/pages/';
const template = await readFile(design + 'example.html', 'utf8');
const svg = async path => 'data:image/svg+xml;base64,' + (await readFile(path)).toString('base64');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
try {
  const page = await browser.newPage();
  await page.setContent(`<!doctype html><html lang="en"><meta charset="utf-8">
    <title>${guide.title}</title>
    ${template.match(/<style>[\s\S]*?<\/style>/)[0]}
    <main>
      <header><img src="${await svg('public/images/icons/logo.svg')}" width="54" alt="">Olivia’s Garden<br>Foundation</header>
      <h1><img src="${await svg(design + 'swallowtail.svg')}" alt="">${guide.title}</h1>
      <p>${guide.intro}</p>
      ${guide.sections.map(({title, steps}) => `<h2>${title}</h2>
        ${steps.map(step => `<label><input type="checkbox"><span>${step}</span></label>`).join('')}`).join('')}
      <footer><img src="${await svg(design + 'okra.svg')}" width="64" alt=""><div>
        <strong>Plan your garden with Good Roots Network</strong>
        <p><a href="https://oliviasgarden.org/good-roots">oliviasgarden.org/good-roots</a></p>
        ${guide.links.map(([label, href]) => `<a href="https://oliviasgarden.org${href}">${label}</a>`).join(' · ')}
      </div></footer>
    </main></html>`);
  await mkdir('public/guides', { recursive: true });
  await page.pdf({ path: 'public' + guide.path + '.pdf', preferCSSPageSize: true, printBackground: true });
} finally {
  await browser.close();
}
