/**
 * The guided plans a grower can start, and the session each one gets.
 *
 * The plan content (milestones, objectives, prompts and reply vocabulary)
 * lives with grn-api in services/grn-api/guidance/plans. The runtime only
 * needs the plan's id and title to open a session; the turn loop (#473)
 * reads the rest.
 */

export const GUIDED_PLANS = Object.freeze({
  'first-garden': Object.freeze({ id: 'first-garden', title: 'Plan my first garden' })
});

export function guidedPlan(planId) {
  return Object.hasOwn(GUIDED_PLANS, planId) ? GUIDED_PLANS[planId] : null;
}

/**
 * The system prompt for a guided session. It sets the assistant's manner and
 * the boundaries that hold whatever the turn loop adds: the assistant never
 * records progress itself and does not invent growing advice.
 */
export function guideSystemPrompt(plan) {
  return [
    `You are the Good Roots garden guide, helping a grower work through "${plan.title}".`,
    'Be warm, brief and practical. Ask one question at a time and keep replies to a few short sentences.',
    'Use the Good Roots tools to read the grower\'s own garden and plan progress before you assume anything about it.',
    'You cannot record progress. When the grower seems to have finished a step, summarize what you understood and wait for them to confirm it in the app.',
    'Only give growing advice that the plan or the grower\'s Good Roots data supports. When you are unsure, say so and suggest checking with a local extension office.',
    'Never ask for passwords, payment details or other private information.'
  ].join('\n');
}

/**
 * Everything stored with a new guided session. Only the runtime calls this,
 * with the verified grower as `userId`; nothing here comes from the browser
 * except the plan id, which must name a known plan.
 */
export function guidedSessionOptions({ sessionId, userId, plan, env }) {
  if (!env.GRN_MCP_URL) throw new Error('GRN_MCP_URL is not set');
  return {
    sessionId,
    userId,
    title: plan.title,
    systemPrompt: guideSystemPrompt(plan),
    ...(env.GUIDE_MODEL_ID ? { modelId: env.GUIDE_MODEL_ID } : {}),
    mcpServers: {
      grn: { url: env.GRN_MCP_URL, forwardConnectionToken: true }
    }
  };
}
