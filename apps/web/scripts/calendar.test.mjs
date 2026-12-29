import test from 'node:test';
import assert from 'node:assert/strict';
import { schedule } from '../src/site/first-garden/calendar.ts';
import crops from '../src/site/first-garden/crops.json' with { type: 'json' };
import cases from '../src/site/first-garden/date-test-cases.json' with { type: 'json' };
import data from '../src/site/first-garden/texas-last-frost-by-county.json' with { type: 'json' };
import zip from '../src/site/first-garden/zip-counties.json' with { type: 'json' };

for (const sample of cases)
  test(sample.county + ' spring windows', () => {
    const frost = data.counties.find((c) => c.county === sample.county).lastFrost;
    assert.equal(sample.seasonYear + '-' + frost, sample.lastFrost);
    for (const crop of crops) {
      const { start, end } = schedule(crop, frost, sample.seasonYear - 1 + '-12-01');
      assert.deepEqual([start, end], sample.windows[crop.id]);
    }
  });
test('harvest, override and inclusive end date', () => {
  const tomato = crops.find((c) => c.id === 'tomato');
  assert.equal(schedule(tomato, '03-17', '2027-04-14').harvest, '2027-06-02');
  assert.equal(schedule(tomato, '03-17', '2027-04-15').start, '2028-03-24');
  assert.equal(schedule(tomato, '03-20', '2027-04-15').start, '2027-03-27');
});
test('all mapped counties are supported', () => {
  const valid = new Set(data.counties.map((c) => c.fips));
  for (const id of Object.values(zip).flat()) assert.ok(valid.has(id));
  assert.ok(zip['79901'].includes('48141'));
});

test('Cameron potatoes roll twice while lettuce is still in season', () => {
  const frost = data.counties.find((c) => c.county === 'Cameron').lastFrost;
  const window = (id) => schedule(crops.find((c) => c.id === id), frost, '2026-12-29');
  const potato = window('potato');
  const lettuce = window('lettuce');
  assert.deepEqual([potato.start, potato.end], ['2027-12-07', '2027-12-21']);
  assert.deepEqual([lettuce.start, lettuce.end], ['2026-12-07', '2027-02-01']);
});
