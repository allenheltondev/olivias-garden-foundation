export const CHAT_ENTITLEMENT_KEY: 'ai.assistant.chat';
export function chatGateState(input?: { tier?: string; entitlements?: unknown }): {
  showChat: boolean;
  showUpgradeCard: boolean;
};
