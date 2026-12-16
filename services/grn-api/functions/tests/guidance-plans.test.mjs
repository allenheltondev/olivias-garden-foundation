import { milestoneMet, recomputeProgress, repliesForTurn, steeringProgress, validProposal } from '../../guidance/first-garden.mjs';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { definePlan, emptyPlanProgress, nextStep, reconcilePlan } from '@readysetcloud/agent/agency';

const directory = new URL('../../guidance/plans/', import.meta.url);
const files = readdirSync(directory).filter(name => name.endsWith('.json'));
const load = name => definePlan(JSON.parse(readFileSync(new URL(name, directory), 'utf8')));

for (const file of files) {
  test(file + ' validates and offers confirmation and help for each objective', () => {
    const plan = load(file);
    assert.equal(file, plan.id + '.json');
    for (const milestone of plan.milestones) {
      assert.ok(milestone.objectives.length, milestone.id);
      for (const objective of milestone.objectives) {
        const replies = objective.quickReplies;
        assert.equal(replies.filter(r => r.action === 'confirm').length, 1, objective.id);
        assert.ok(replies.some(r => r.action === 'not_sure'), objective.id);
        assert.equal(new Set(replies.map(r => r.label)).size, replies.length, objective.id);
      }
    }
  });
}

const window = { crop: 'Tomatoes', method: 'indoor-sow', start: '2027-03-08', end: '2027-03-15' };
const answers = {
  locationType: 'Yard', sunHours: 'More than 6 hours', waterSource: 'Hose',
  bedType: 'Container', drainage: 'drains', growingMedium: 'Potting mix',
  crop: window.crop, startMethod: window.method, plantingWindow: window,
  plantingMethod: 'transplant', moisture: 'moist'
};

test('the first garden advances in order only after a milestone is observed', () => {
  const plan = load('first-garden.json');
  let progress = emptyPlanProgress(plan);
  const at = '2026-12-16T00:00:00Z';
  let previous;
  const steps = [
    ['Spot chosen', ['choose-spot', 'check-sun', 'plan-watering']],
    ['Bed in the ground', ['choose-bed', 'check-drainage', 'prepare-soil']],
    ['Ready to plant', ['choose-crop', 'choose-method', 'check-timing']],
    ['Plants in', ['plant-crop', 'check-moisture']]
  ];
  for (const [title, objectives] of steps) {
    const { milestone } = nextStep(plan, progress);
    assert.equal(milestone.title, title);
    assert.deepEqual(milestone.dependsOn, previous ? [previous] : []);
    for (const id of objectives) {
      const { objective } = nextStep(plan, progress);
      assert.equal(objective.id, id);
      assert.ok(repliesForTurn(objective, progress).every(r => r.action !== 'confirm'));
      const [field] = objective.captures;
      const captured = { [field]: answers[field] };
      assert.deepEqual(repliesForTurn(objective, progress, captured).map(r => r.action), ['confirm']);
      progress = reconcilePlan(plan, progress, [{ kind: 'objective', id, status: 'done', captured, at }]);
      assert.deepEqual(progress.objectives[id].captured, captured);
    }
    assert.equal(nextStep(plan, progress).objective, null);
    assert.equal(milestoneMet(milestone, progress), true);
    for (const objective of milestone.objectives) {
      for (const status of ['skipped', 'n/a', 'open']) {
        const changed = reconcilePlan(plan, progress, [{ kind: 'objective', id: objective.id, status, at }]);
        assert.equal(milestoneMet(milestone, changed), false, objective.id);
      }
    }
    previous = milestone.id;
    progress = reconcilePlan(plan, progress, [{ kind: 'milestone', id: milestone.id, met: true, at }]);
  }
  assert.equal(nextStep(plan, progress), null);
});

function completedPlan(plan, at) {
  const facts = plan.milestones.flatMap(m => m.objectives.map(({ id, captures: [field] }) => ({
    kind: 'objective', id, status: 'done', captured: { [field]: answers[field] }, at
  })));
  return recomputeProgress(plan, reconcilePlan(plan, emptyPlanProgress(plan), facts), at);
}

test('blocked answers and unknown dates cannot confirm or satisfy a milestone on resume', () => {
  const plan = load('first-garden.json');
  const at = '2026-12-16T00:00:00Z';
  const saved = completedPlan(plan, at);
  const progress = JSON.parse(JSON.stringify(saved));
  assert.deepEqual(progress.objectives['check-timing'].captured.plantingWindow, window);
  const timing = plan.milestones[2].objectives[2];
  assert.equal(validProposal(timing, { plantingWindow: { ...window, end: undefined } }, progress), true);
  for (const [id, invalid] of [
    ['check-drainage', ['Water pools here', 'Not sure', 'blocked']],
    ['plant-crop', ['Still indoors', 'direct-sow', 'I planted them']],
    ['check-timing', ['Now', 'Later this season', 'Not sure', null,
      { ...window, start: '2027-02-29' }, { ...window, end: '2027-03-01' },
      { ...window, method: 'transplant' }, { ...window, crop: 'Peas' }]]
  ]) {
    const milestone = plan.milestones.find(m => m.objectives.some(o => o.id === id));
    const objective = milestone.objectives.find(o => o.id === id);
    for (const value of invalid) {
      const captured = { [objective.captures[0]]: value };
      assert.ok(repliesForTurn(objective, progress, captured).every(r => r.action !== 'confirm'));
      const changed = reconcilePlan(plan, progress, [{ kind: 'objective', id, status: 'done', captured, at }]);
      assert.equal(milestoneMet(milestone, changed), false, id);
    }
  }
});

for (const [id, captured, updated] of [
  ['choose-crop', { crop: 'Peas' }, { ...window, crop: 'Peas' }],
  ['choose-method', { startMethod: 'direct-sow' }, { ...window, method: 'direct-sow' }]
]) {
  test(id + ' changes reopen timing and downstream work until reconfirmed', () => {
    const plan = load('first-garden.json');
    const at = '2026-12-16T00:00:00Z';
    const completed = completedPlan(plan, at);
    assert.equal(nextStep(plan, completed), null);
    const changed = reconcilePlan(plan, completed, [{ kind: 'objective', id, status: 'done', captured, at }]);
    const reset = recomputeProgress(plan, changed, at);
    assert.deepEqual(Object.values(reset.milestones).map(m => m.met), [true, true, false, false]);
    for (const key of ['check-timing', 'plant-crop', 'check-moisture']) {
      assert.equal(reset.objectives[key].status, 'open');
      assert.deepEqual(reset.objectives[key].captured, {});
    }
    assert.deepEqual(recomputeProgress(plan, reset, at), reset);
    const step = nextStep(plan, steeringProgress(reset));
    assert.equal(step.objective.id, 'check-timing');
    assert.ok(repliesForTurn(step.objective, reset).some(r => r.action === 'request_date'));
    const confirmation = { plantingWindow: updated };
    assert.deepEqual(repliesForTurn(step.objective, reset, confirmation).map(r => r.action), ['confirm']);
    const accepted = reconcilePlan(plan, reset, [
      { kind: 'objective', id: step.objective.id, captured: confirmation, status: 'done', at }
    ]);
    const resumed = recomputeProgress(plan, accepted, at);
    assert.equal(resumed.milestones['ready-to-plant'].met, true);
    assert.equal(nextStep(plan, steeringProgress(resumed)).objective.id, 'plant-crop');
  });
}

test('required skips remain recorded and actionable', () => {
  const plan = load('first-garden.json');
  const at = '2026-12-16T00:00:00Z';
  for (const status of ['skipped', 'n/a']) {
    const changed = reconcilePlan(plan, completedPlan(plan, at), [
      { kind: 'objective', id: 'check-drainage', status, at }
    ]);
    const saved = recomputeProgress(plan, changed, at);
    assert.equal(nextStep(plan, steeringProgress(saved)).objective.id, 'check-drainage');
    assert.equal(saved.objectives['check-drainage'].status, status);
    assert.deepEqual(saved.objectives['check-drainage'].captured, {});
    const confirmed = reconcilePlan(plan, saved, [
      { kind: 'objective', id: 'check-drainage', status: 'done', captured: { drainage: 'drains' }, at }
    ]);
    assert.equal(nextStep(plan, steeringProgress(recomputeProgress(plan, confirmed, at))).objective.id, 'choose-crop');
    assert.equal(saved.milestones['plants-in'].met, false);
  }
});
