/** The entitlement the guided chat needs (config/entitlements/v1.tiers.json). */
export const CHAT_ENTITLEMENT_KEY = 'ai.assistant.chat';

/**
 * What the app shows for a `GET /me/entitlements` answer: the chat only when it
 * lists the chat key, the upgrade card for everything else, including a missing
 * or malformed answer. The tier name is not consulted. This only decides what
 * is drawn; services/grn-agent enforces the gate.
 */
export function chatGateState({ entitlements } = {}) {
  const showChat = Array.isArray(entitlements) && entitlements.includes(CHAT_ENTITLEMENT_KEY);
  return { showChat, showUpgradeCard: !showChat };
}
