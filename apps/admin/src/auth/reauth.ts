import { signOut } from 'aws-amplify/auth';

const foundationHomeUrl = import.meta.env.VITE_FOUNDATION_URL
  ? import.meta.env.VITE_FOUNDATION_URL.replace(/\/+$/, '')
  : 'https://oliviasgarden.org';

/**
 * Sign out here and on the foundation site, then sign in again and come back
 * to `returnUrl`. Used where an action needs a recent sign-in (minting an
 * operator MCP key). `reauth=1` tells the foundation's /login to drop its own
 * stored session instead of passing it straight back.
 */
export async function signInAgain(returnUrl: string = window.location.href): Promise<void> {
  try {
    await signOut();
  } catch {
    // The local session is replaced by the new one either way.
  }
  const params = new URLSearchParams({ reauth: '1', redirect: returnUrl });
  window.location.assign(`${foundationHomeUrl}/login?${params.toString()}`);
}
