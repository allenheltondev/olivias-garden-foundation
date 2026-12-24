/**
 * The app-side seam for the Pro chat gate (#503), mirroring the runtime
 * gate in services/grn-agent/src/chat-entitlement.mjs.
 *
 * The guided garden chat is a Pro feature. A grower whose entitlements
 * include `ai.assistant.chat` sees the chat entry point; everyone else —
 * free, supporter, or a lookup that has not resolved — sees an upgrade card
 * instead. Missing or malformed input fails closed (upgrade card), so the UI
 * never offers a chat the runtime would refuse.
 */

export const CHAT_ENTITLEMENT_KEY = 'ai.assistant.chat';

/**
 * What the app shows for the chat entry point.
 *
 * @param {{ tier?: string, entitlements?: string[] }} input the grower's
 *   tier and entitlement keys, as `GET /me/entitlements` returns them.
 * @returns {{ showChat: boolean, showUpgradeCard: boolean }} `showChat` only
 *   when `entitlements` includes `ai.assistant.chat`; `showUpgradeCard`
 *   otherwise, including missing or malformed input.
 */
export function chatGateState({ tier, entitlements } = {}) {
  const allowed =
    Array.isArray(entitlements) && entitlements.includes(CHAT_ENTITLEMENT_KEY);
  return {
    showChat: allowed,
    showUpgradeCard: !allowed
  };
}
