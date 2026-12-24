/**
 * The Pro gate on the guided garden chat in the app (#503).
 *
 * The runtime (services/grn-agent) enforces the gate on every turn; this seam
 * mirrors it in the UI so a free or supporter grower sees an upgrade card
 * instead of the chat entry point. It fails closed: missing or malformed
 * input shows the upgrade card, never the chat.
 */

export const CHAT_ENTITLEMENT_KEY = 'ai.assistant.chat';

/**
 * `{tier, entitlements} = {}` → `{ showChat, showUpgradeCard }`.
 * Chat only when `entitlements` is an array that includes
 * `ai.assistant.chat`; the upgrade card otherwise.
 */
export function chatGateState({ tier, entitlements } = {}) {
  const allowed =
    Array.isArray(entitlements) && entitlements.includes(CHAT_ENTITLEMENT_KEY);
  return {
    showChat: allowed,
    showUpgradeCard: !allowed,
    tier: typeof tier === 'string' ? tier : undefined
  };
}
