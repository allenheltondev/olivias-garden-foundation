/**
 * Who sees the garden guide chat (#503). This only decides what the app shows:
 * services/grn-agent enforces the entitlement on every turn.
 */

export const CHAT_ENTITLEMENT_KEY = 'ai.assistant.chat';

/**
 * Takes a `/me/entitlements` snapshot. Anything missing or malformed shows the
 * upgrade card rather than the chat.
 */
export function chatGateState(snapshot) {
  const entitlements = snapshot?.entitlements;
  const showChat = Array.isArray(entitlements) && entitlements.includes(CHAT_ENTITLEMENT_KEY);
  return { showChat, showUpgradeCard: !showChat };
}
