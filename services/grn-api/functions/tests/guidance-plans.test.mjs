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
      assert.equal(nextStep(plan, progress).objective.id, id);
      progress = reconcilePlan(plan, progress, [{ kind: 'objective', id, status: 'done', at }]);
    }
    assert.equal(nextStep(plan, progress).objective, null);
    previous = milestone.id;
    progress = reconcilePlan(plan, progress, [{ kind: 'milestone', id: milestone.id, met: true, at }]);
  }
  assert.equal(nextStep(plan, progress), null);
});
