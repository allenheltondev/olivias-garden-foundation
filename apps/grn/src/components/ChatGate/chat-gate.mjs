export const CHAT_ENTITLEMENT_KEY = 'ai.assistant.chat';

/** Chat only for growers whose entitlements include the chat key. Anything else shows the upgrade card. */
export function chatGateState({ entitlements } = {}) {
  const showChat = Array.isArray(entitlements) && entitlements.includes(CHAT_ENTITLEMENT_KEY);
  return { showChat, showUpgradeCard: !showChat };
}
