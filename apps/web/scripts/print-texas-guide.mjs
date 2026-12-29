// Run from apps/web with node scripts/print-texas-guide.mjs after editing the checklist.
import { plantingMap } from './texas-map.mjs';
import { writeFile } from 'node:fs/promises';
import sharp from 'sharp';
import { chromium } from '@playwright/test';
import { mkdir, readFile } from 'node:fs/promises';
import guide from '../src/site/texas-garden.json' with { type: 'json' };

const design = '../../docs/design/pages/';
const template = await readFile(design + 'example.html', 'utf8');
const svg = async path => 'data:image/svg+xml;base64,' + (await readFile(path)).toString('base64');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
try {
  await mkdir('public/guides', { recursive: true });
  await writeFile('public' + guide.map.image, plantingMap(guide.map));
  const page = await browser.newPage();
  const photos = await Promise.all(guide.sections.map(async ({ image }) =>
    'data:image/jpeg;base64,' + (await sharp('public' + image).jpeg({ quality: 85 }).toBuffer()).toString('base64')));
  const sections = guide.sections.map(({ title, steps, alt, caption }, i) => `
    <section>
      <figure><img src="${photos[i]}" alt="${alt}"><figcaption>${caption}</figcaption></figure>
      <div><h2>${title}</h2>
        ${steps.map(step => `<label><input type="checkbox"><span>${step}</span></label>`).join('')}
      </div>
    </section>`);
  await page.setContent(`<!doctype html><html lang="en"><meta charset="utf-8">
    <title>${guide.title}</title>
    ${template.match(/<style>[\s\S]*?<\/style>/)[0]}
    <style>
      main + main { break-before:page }
      section { display:grid;grid-template-columns:168px 1fr;gap:20px;align-items:center;
        border-top:1px solid #6f8f5f;margin-top:12px;padding-top:12px;break-inside:avoid }
      figure {margin:0}
      figure img {width:168px;height:142px;object-fit:cover;border-radius:8px}
      figcaption {font:bold 11pt/1.2 Georgia,serif;color:#4f3825}
      h1 {font-size:28pt;margin-top:10px}
      h2 {margin:0;font-size:16pt}
      label {margin:6px 0;line-height:1.29}
    </style>
    <main>
      <header><img src="${await svg('public/images/icons/logo.svg')}" width="54" alt="">Olivia’s Garden<br>Foundation</header>
      <h1><img src="${await svg(design + 'swallowtail.svg')}" alt="">${guide.title}</h1>
      <p>${guide.intro}</p>
      ${sections.slice(0, 3).join('')}
      <p><a href="${guide.county}">Find your county office at agrilifeextension.tamu.edu/counties</a></p>
    </main>
    <main>
      <header><img src="${await svg('public/images/icons/logo.svg')}" width="54" alt="">Olivia’s Garden<br>Foundation<small>Texas kitchen garden · 2/3</small></header>
      <h1>Your first four weeks</h1>
      ${sections.slice(3).join('')}
      <footer><img src="${await svg(design + 'okra.svg')}" width="64" alt=""><div>
        <strong>Plan your garden with Good Roots Network</strong>
        <p><a href="https://oliviasgarden.org/good-roots">oliviasgarden.org/good-roots</a></p>
        ${guide.links.map(([label, href]) => `<a href="https://oliviasgarden.org${href}">${label}</a>`).join(' · ')}
      </div></footer>
    </main>
    <main>
      <header><img src="${await svg('public/images/icons/logo.svg')}" width="54" alt="">Olivia’s Garden<br>Foundation<small>Texas kitchen garden · 3/3</small></header>
      <h1>${guide.map.title}</h1>
      <p>${guide.map.note}</p>
      <img style="display:block;margin:auto;width:383px" src="${await svg('public' + guide.map.image)}" alt="Spring planting regions for bush beans">
      <table style="width:100%;text-align:left;font-size:10.5pt;line-height:1.17;border-spacing:5px 3px">
        <tr><th>Region / city</th><th>Bush beans</th><th>Radishes</th><th>Local tip</th></tr>
        ${guide.map.regions.map(({ region, city, beans, radishes, source, tip }, i) =>
          `<tr><td style="width:23%">${i+1}. ${region}<br><a href="${source}">${city}</a></td>
            <td style="width:16%">${beans}</td><td style="width:16%">${radishes}</td><td>${tip}</td></tr>`).join('')}
      </table>
      <p style="font-size:10pt">${guide.map.key} <a href="${guide.county}">Find your county office</a></p>
    </main></html>`);
  await page.evaluate(() => Promise.all(Array.from(document.images, img => img.decode())));
  await page.pdf({ path: 'public' + guide.path + '.pdf', preferCSSPageSize: true, printBackground: true });
} finally {
  await browser.close();
}
