export declare const CHAT_ENTITLEMENT_KEY = 'ai.assistant.chat';

export interface ChatGateInput {
  tier?: string;
  entitlements?: string[];
}

export interface ChatGateState {
  showChat: boolean;
  showUpgradeCard: boolean;
}

export declare function chatGateState(input?: ChatGateInput): ChatGateState;
