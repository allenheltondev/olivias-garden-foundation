export const CHAT_ENTITLEMENT_KEY = 'ai.assistant.chat';

/** Chat only when the grower's entitlements include it; anything else fails closed to the upgrade card. */
export function chatGateState({ tier, entitlements } = {}) {
  void tier;
  const showChat = Array.isArray(entitlements) && entitlements.includes(CHAT_ENTITLEMENT_KEY);
  return { showChat, showUpgradeCard: !showChat };
}
