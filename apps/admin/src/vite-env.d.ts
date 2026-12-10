/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_FOUNDATION_URL?: string;
  readonly VITE_GRN_URL?: string;
  /** GRN API base URL, used by the API access request queue. */
  readonly VITE_GRN_API_URL?: string;
  /** Admin API base URL (`https://api.<domain>/admin` in deployed environments). */
  readonly VITE_ADMIN_API_URL?: string;
  /** Optional override for the operator MCP keys endpoint (`https://api.<domain>/mcp/keys`). */
  readonly VITE_MCP_KEYS_URL?: string;
  /** Optional link to the newsletter app, where issues are written and sent. */
  readonly VITE_NEWSLETTER_APP_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
