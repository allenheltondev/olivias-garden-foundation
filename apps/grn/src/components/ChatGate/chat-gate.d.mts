export declare const CHAT_ENTITLEMENT_KEY: 'ai.assistant.chat';

export declare function chatGateState(snapshot?: {
  tier?: string;
  entitlements?: string[];
}): { showChat: boolean; showUpgradeCard: boolean };
