import { createDbClient } from '../../scripts/db-client.mjs';

async function query(sql, values) {
  const client = await createDbClient();
  await client.connect();
  try {
    return (await client.query(sql, values)).rows;
  } finally {
    await client.end();
  }
}

export async function listDonorBees(status, page, limit, run = query) {
  const rows = await run(`
    with matches as (
      select b.id, b.name, b.first_paid_at as "firstPaidAt", c.cut_at as "cutAt",
             case when c.cut_at is null then 'pending' else 'cut' end as status
        from donor_bees b left join donor_bee_cuts c on c.donation_id = b.id
       where (c.cut_at is null) = ($1 = 'pending')
    )
    select (select count(*)::int from matches) as total,
           array_to_json(array(select m from matches m order by "firstPaidAt", id limit $2 offset $3)) as data
  `, [status, limit, (page - 1) * limit]);
  return { ...rows[0], page, limit };
}

export async function setDonorBeeStatus(id, status, run = query) {
  const change = status === 'cut'
    ? `insert into donor_bee_cuts (donation_id) select id from target
       on conflict (donation_id) do update set cut_at = donor_bee_cuts.cut_at returning cut_at`
    : 'delete from donor_bee_cuts where donation_id in (select id from target) returning null::timestamptz as cut_at';
  const [bee] = await run(`
    with target as (select id, name from donor_bees where id = $1),
         changed as (${change})
    select id, name, (select cut_at from changed) as "cutAt" from target
  `, [id]);
  return bee ? { ...bee, status } : null;
}
