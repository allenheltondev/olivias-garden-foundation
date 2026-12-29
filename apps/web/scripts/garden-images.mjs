import sharp from 'sharp';
import { readdirSync } from 'node:fs';
const dir = 'artwork/first-garden/';
for (const file of readdirSync(dir)) {
  if (!file.endsWith('.png') || file.startsWith('watercolor')) continue;
  await sharp(dir + file)
    .resize({ width: 720, withoutEnlargement: true })
    .webp({ quality: 86 })
    .toFile('public/images/first-garden/' + file.replace('.png', '.webp'));
}
