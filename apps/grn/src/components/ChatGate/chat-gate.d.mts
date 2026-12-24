export declare const CHAT_ENTITLEMENT_KEY: 'ai.assistant.chat';

export interface ChatGateState {
  showChat: boolean;
  showUpgradeCard: boolean;
  tier?: string;
}

export declare function chatGateState(input?: {
  tier?: string;
  entitlements?: string[];
}): ChatGateState;
