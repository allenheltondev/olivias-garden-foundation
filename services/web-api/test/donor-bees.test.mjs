import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { listDonorBees, setDonorBeeStatus } from '../../okra-api/src/services/donor-bees.mjs';

const db = new PGlite();
const run = async (sql, params) => (await db.query(sql, params)).rows;
const list = async (status = 'pending') => (await listDonorBees(status, 1, 100, run)).data;
const dir = new URL('../db/migrations/', import.meta.url);
const migrate = (file) => db.exec(readFileSync(new URL(file, dir), 'utf8'));

let migratedCuts;

beforeAll(async () => {
  await db.exec('create table users(id uuid primary key)');
  for (const file of readdirSync(dir).sort()) {
    if (/^(0001|0007|0009|0010|0011)_/.test(file)) await migrate(file);
  }
  await db.exec(`insert into donation_events
    (donation_mode, amount_cents, anonymous_donation, dedication_name, stripe_subscription_id)
    values ('recurring', 500, true, 'Anonymous donor', 'sub_old')`);
  await migrate('0012_bee_inscriptions.sql');

  // Existing cuts may reference the earlier receipt or both gifts.
  await db.exec(`with gifts as (
    insert into donation_events
      (donation_mode, amount_cents, donor_email, dedication_name, received_at, paid_at)
    values ('one_time',500,'old@example.org','May','2026-01-01','2026-01-03'),
           ('one_time',500,'old@example.org','May','2026-01-02','2026-01-02')
    returning id, received_at
  )
  insert into donor_bee_cuts (donation_id, cut_at)
  select id, received_at + interval '5 days' from gifts`);
  await migrate('0013_bee_settlement_order.sql');
  migratedCuts = await run(`select paid_at, cut_at from donor_bee_cuts
    join donation_events on donation_events.id = donation_id`);
  await db.exec("delete from donation_events where donor_email='old@example.org'");
}, 60000);

beforeEach(() => db.exec('begin'));
afterEach(() => db.exec('rollback'));
afterAll(() => db.close());

it('keeps different dedications separate, groups repeats and honors sponsor consent', async () => {
  await db.exec(`insert into donation_events
    (donation_mode, amount_cents, donor_email, donor_name, dedication_name, donation_kind, public_recognition_consent)
    values ('one_time',500,'a@example.org','Payer','  Rose  ','standard',false),
           ('one_time',500,'a@example.org','Payer','Rose','standard',false),
           ('one_time',500,'a@example.org','Payer','Lily','pay_it_forward',false),
           ('one_time',500,null,'Private',null,'sponsorship',false),
           ('one_time',500,null,'Public',null,'sponsorship',true)`);
  const names = (await list()).map(b => b.name);
  expect(names.filter(n => n === 'Rose')).toHaveLength(1);
  expect(names).toEqual(expect.arrayContaining(['Lily', 'Public']));
  expect(names).not.toContain('Payer');
  expect(names).not.toContain('Private');
});

it('keeps a historical anonymous name through a renewal, refund and reopening', async () => {
  const [bee] = await run("select id, bee_nickname as name from donation_events where stripe_subscription_id='sub_old'");
  expect(bee.name).toMatch(/^Anonymous • [A-Za-z]+ [A-Za-z]+$/);
  expect(bee.name.length).toBeLessThanOrEqual(28);
  const cut = await setDonorBeeStatus(bee.id, 'cut', run);
  await db.exec(`insert into donation_events
    (donation_mode, amount_cents, stripe_subscription_id, stripe_invoice_id, donor_name, dedication_name)
    values ('recurring',500,'sub_old','in_old','Private','Anonymous donor');
    update donation_events set payment_status='refunded' where stripe_subscription_id='sub_old' and stripe_invoice_id is null;`);
  expect(await list('cut')).toEqual([expect.objectContaining(bee)]);
  expect(await setDonorBeeStatus(bee.id, 'cut', run)).toEqual(cut);
  expect((await list()).map(b => b.name)).not.toContain('Anonymous donor');
  await setDonorBeeStatus(bee.id, 'pending', run);
  expect(await list()).toContainEqual(expect.objectContaining(bee));
});

it('preserves explicit anonymous text and keeps matching random names independent', async () => {
  await db.exec(`insert into donation_events
    (donation_mode, amount_cents, anonymous_donation, donor_name, dedication_name)
    values ('one_time',500,true,'Secret','  For Ada '),
           ('one_time',500,true,'Secret','Anonymous donor');`);
  const names = (await list()).map(b => b.name);
  expect(names).toEqual(expect.arrayContaining(['For Ada', 'Anonymous donor']));
  const [explicit] = await run("select bee_dedication_blank from donation_events where donor_name='Secret' and dedication_name='Anonymous donor'");
  expect(explicit.bee_dedication_blank).toBe(false);
  expect(names).not.toContain('Secret');
  const before = await list();
  await db.exec(`create or replace function random_bee_nickname() returns text
      language sql volatile as $$ select 'Anonymous • Honey Houdini' $$;`);
  expect(await list()).toEqual(before);
  const twins = await run(`insert into donation_events
    (donation_mode, amount_cents, anonymous_donation, donor_email, dedication_name)
    values ('one_time',500,true,'same@example.org',null),
           ('one_time',500,true,'same@example.org','  ') returning id, bee_nickname as name`);
  expect(twins.map(b => b.name)).toEqual(Array(2).fill('Anonymous • Honey Houdini'));
  await setDonorBeeStatus(twins[0].id, 'cut', run);
  expect(await list()).toContainEqual(expect.objectContaining(twins[1]));
  expect(await list()).not.toContainEqual(expect.objectContaining(twins[0]));
});

it('keeps the first settled bee and its cut date when an earlier checkout settles late', async () => {
  const [early, paid] = await run(`insert into donation_events
    (donation_mode, amount_cents, donor_email, dedication_name, received_at, paid_at, payment_status)
    values ('one_time',500,'bee@example.org','June','2026-01-01',null,'pending'),
           ('one_time',500,'bee@example.org','June','2026-01-02','2026-01-02','paid')
    returning id`);
  await setDonorBeeStatus(paid.id, 'cut', run);
  const [cut] = await list('cut');
  expect(cut.id).toBe(paid.id);
  expect(cut.cutAt).toBeTruthy();

  await run("update donation_events set payment_status='paid', paid_at='2026-01-03' where id=$1", [early.id]);
  expect(await list('cut')).toEqual([cut]);
  expect((await list()).some(bee => bee.name === 'June')).toBe(false);

  await run("update donation_events set payment_status='refunded' where id=$1", [paid.id]);
  expect(await list('cut')).toEqual([expect.objectContaining({ id: paid.id, cutAt: cut.cutAt })]);
});

it('moves existing cuts to the first settled gift and retains the earliest timestamp', () => {
  expect(migratedCuts).toEqual([{
    paid_at: new Date('2026-01-02T00:00:00Z'),
    cut_at: new Date('2026-01-06T00:00:00Z'),
  }]);
});
