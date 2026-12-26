export const CHAT_ENTITLEMENT_KEY = 'ai.assistant.chat';

/** Chat only for a clear yes. Missing or malformed input shows the upgrade card. */
export function chatGateState({ tier, entitlements } = {}) {
  const showChat = Array.isArray(entitlements) && entitlements.includes(CHAT_ENTITLEMENT_KEY);
  return { showChat, showUpgradeCard: !showChat };
}
