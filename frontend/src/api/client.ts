import axios, { AxiosError } from "axios";
import { InteractionRequiredAuthError } from "@azure/msal-browser";
import { tokenRequest } from "@/auth/msalConfig";
import { getMsal } from "@/auth/msal";
import { getLocalToken, hasValidLocalToken, clearLocalToken } from "@/auth/localSession";

export const apiClient = axios.create({
  baseURL: "/api/v1",
  headers: {
    "Content-Type": "application/json",
  },
  timeout: 30_000,
});

apiClient.interceptors.request.use(async (config) => {
  // 1. Local-account session takes priority if present
  if (hasValidLocalToken()) {
    const token = getLocalToken();
    if (token) {
      config.headers = config.headers ?? {};
      config.headers.Authorization = `Bearer ${token}`;
      return config;
    }
  }

  // 2. Entra ID via MSAL. getMsal() väntar ut initieringen, så en begäran
  // som går iväg tidigt kan aldrig anropa en oinitierad instans.
  const msal = await getMsal();
  if (msal) {
    const account = msal.getActiveAccount() ?? msal.getAllAccounts()[0];
    if (account) {
      try {
        const result = await msal.acquireTokenSilent({
          ...tokenRequest,
          account,
        });
        config.headers = config.headers ?? {};
        config.headers.Authorization = `Bearer ${result.accessToken}`;
        return config;
      } catch (err) {
        // The Entra session has lapsed: sign in again rather than sending the
        // request without credentials. Several requests can land here at
        // once; MSAL rejects all but the first redirect, which is fine.
        if (err instanceof InteractionRequiredAuthError) {
          msal.acquireTokenRedirect({ ...tokenRequest, account }).catch(() => {});
        }
      }
    }
  }

  // No credentials: the request goes out unauthenticated and the backend
  // answers 401. The API key is for scripts and must never reach the browser.
  return config;
});

// Endpoints that proxy to external systems and propagate the upstream status
// code verbatim. A 401 from these means the user-supplied external credential
// is bad — not that the user's EA session is invalid — so don't sign them out.
const UPSTREAM_PROXY_PATHS = [
  "/import/platform/",      // IntegrationPlatform proxy used by the import wizard
];

function isUpstreamProxyRequest(url: string | undefined): boolean {
  if (!url) return false;
  return UPSTREAM_PROXY_PATHS.some((p) => url.includes(p));
}

/**
 * The API's own words for what went wrong. A rejected field comes as a list
 * (one entry per field, "Value error, <why>"); the reasons are what the user
 * needs, not "[object Object]".
 */
export function detailText(detail: unknown): string | undefined {
  if (typeof detail === "string") return detail || undefined;
  if (Array.isArray(detail)) {
    const reasons = detail
      .map((d) => (d && typeof d === "object" && typeof (d as { msg?: unknown }).msg === "string" ? (d as { msg: string }).msg : ""))
      .map((m) => m.replace(/^Value error, /, ""))
      .filter(Boolean);
    return reasons.length ? reasons.join(" ") : undefined;
  }
  return undefined;
}

apiClient.interceptors.response.use(
  (res) => res,
  (error: AxiosError) => {
    // Auto-logout local sessions when the backend rejects OUR token —
    // but never on an upstream proxy 401, which reflects an external credential.
    if (
      error.response?.status === 401
      && hasValidLocalToken()
      && !isUpstreamProxyRequest(error.config?.url)
    ) {
      clearLocalToken();
    }
    const message =
      detailText((error.response?.data as { detail?: unknown })?.detail) ??
      error.message ??
      "An unexpected error occurred";
    // Statuskoden följer med: inloggningsspärren skiljer "kontot släpps inte
    // in" (401) från ett tillfälligt fel.
    return Promise.reject(Object.assign(new Error(message), { status: error.response?.status }));
  }
);
