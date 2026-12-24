/**
 * The app-side seam of the Pro gate on the guided garden chat (#503).
 *
 * The runtime gate (services/grn-agent/src/chat-entitlement.mjs) is the one
 * that refuses a turn; this module only decides what the app shows. It fails
 * closed the same way: unless the grower's entitlements clearly include
 * `ai.assistant.chat`, the chat entry point is replaced by an upgrade card.
 * Missing or malformed input shows the card, never the chat.
 */

export const CHAT_ENTITLEMENT_KEY = 'ai.assistant.chat';

/**
 * What the app should show for a grower's chat entry point.
 *
 * `chatGateState({ tier, entitlements })` returns:
 * - `{ showChat: true, showUpgradeCard: false }` when `entitlements` is an
 *   array that includes `ai.assistant.chat`.
 * - `{ showChat: false, showUpgradeCard: true }` otherwise — free, supporter,
 *   a tier without the key, or missing/malformed input.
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
