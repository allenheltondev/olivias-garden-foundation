// Reference contract for the first-garden plan. The host supplies trusted
// progress and binds a summarized proposal to the current turn (see README).
function localDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function confirmed(progress, id, field) {
  const entry = progress.objectives[id];
  return entry?.status === 'done' ? entry.captured?.[field] : undefined;
}

export function validProposal(objective, captured, progress) {
  const value = captured?.[objective.captures[0]];
  const method = confirmed(progress, 'choose-method', 'startMethod');
  if (objective.id === 'check-timing') {
    return typeof value?.crop === 'string' && Boolean(value.crop.trim()) &&
      value.crop === confirmed(progress, 'choose-crop', 'crop') &&
      ['direct-sow', 'indoor-sow', 'transplant'].includes(method) && value.method === method &&
      localDate(value.start) &&
      (value.end === undefined || (localDate(value.end) && value.end >= value.start));
  }
  if (typeof value !== 'string' || !value.trim()) return false;
  if (objective.id === 'plant-crop') {
    if (method === 'direct-sow') return value === 'direct-sow';
    return ['indoor-sow', 'transplant'].includes(method) && value === 'transplant';
  }
  const choices = objective.quickReplies.filter(r => r.action === 'propose');
  if (choices.length) return choices.some(r => r.value === value);
  return !objective.quickReplies.some(r => r.action && r.label === value.trim());
}

export function repliesForTurn(objective, progress, summarizedCapture) {
  const ready = validProposal(objective, summarizedCapture, progress);
  return objective.quickReplies.filter(r => (r.action === 'confirm') === ready);
}

export function milestoneMet(milestone, progress) {
  return milestone.objectives.every(objective => {
    const entry = progress.objectives[objective.id];
    return entry?.status === 'done' && validProposal(objective, entry.captured, progress);
  });
}

// Run after an accepted, revision-checked write, in plan order. Replace
// invalidated answers outright: reconcilePlan merges captures on updates.
export function recomputeProgress(plan, progress, at) {
  const objectives = { ...progress.objectives };
  const milestones = { ...progress.milestones };
  const result = { ...progress, objectives, milestones };
  for (const milestone of plan.milestones) {
    const available = milestone.dependsOn.every(id => milestones[id]?.met);
    for (const objective of milestone.objectives) {
      const entry = objectives[objective.id];
      if (entry?.status === 'skipped' || entry?.status === 'n/a') {
        objectives[objective.id] = { ...entry, captured: {} };
      }
      if (entry?.status !== 'done') continue;
      const needsPlanting = objective.id === 'check-moisture' && objectives['plant-crop']?.status !== 'done';
      if (!available || needsPlanting || !validProposal(objective, entry.captured, result)) {
        objectives[objective.id] = { status: 'open', captured: {}, since: at, observedAt: at };
      }
    }
    const met = available && milestoneMet(milestone, result);
    if (milestones[milestone.id]?.met !== met) {
      milestones[milestone.id] = { met, since: at, observedAt: at };
    }
  }
  return result;
}

// Preserve the recorded response for the API. Only the steering view treats
// skipped and inapplicable required objectives as open for the next prompt.
export function steeringProgress(progress) {
  const objectives = { ...progress.objectives };
  for (const [id, entry] of Object.entries(objectives)) {
    if (entry.status === 'skipped' || entry.status === 'n/a') {
      objectives[id] = { ...entry, status: 'open', captured: {} };
    }
  }
  return { ...progress, objectives };
}
