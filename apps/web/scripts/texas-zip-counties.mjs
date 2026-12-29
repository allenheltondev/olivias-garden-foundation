// Pipe the Census 2020 ZCTA-to-county relationship file into this script.
// https://www2.census.gov/geo/docs/maps-data/data/rel2020/zcta520/tab20_zcta520_county20_natl.txt
import { readFileSync, writeFileSync } from 'node:fs';
const areas = {};
for (const line of readFileSync(0, 'utf8').split('\n')) {
  const fields = line.split('|');
  if (fields[9]?.startsWith('48') && Number(fields[16]) > 0) {
    (areas[fields[1]] ??= []).push(fields[9]);
  }
}
if (Object.keys(areas).length < 1800) throw Error('Incomplete Texas ZIP data');
writeFileSync(
  new URL('../src/site/first-garden/zip-counties.json', import.meta.url),
  JSON.stringify(areas, null, 1) + '\n',
);
