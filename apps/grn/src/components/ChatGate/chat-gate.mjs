/** The entitlement the grn-agent runtime requires for a chat turn. */
export const CHAT_ENTITLEMENT_KEY = 'ai.assistant.chat';

/**
 * What to show for the grower's `GET /me/entitlements` snapshot. Fails closed:
 * without a list that names the chat key, the grower sees the upgrade card.
 * The runtime enforces the same rule; this only decides what the app offers.
 */
export function chatGateState(snapshot) {
  const entitlements = snapshot?.entitlements;
  const showChat = Array.isArray(entitlements) && entitlements.includes(CHAT_ENTITLEMENT_KEY);
  return { showChat, showUpgradeCard: !showChat };
}
