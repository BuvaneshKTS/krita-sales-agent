export const WORKSPACE_SCOPES = [
  'openid',
  'email',
  'profile',
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar.events.freebusy',
  'https://www.googleapis.com/auth/meetings.space.created',
] as const;

// Public Google OAuth Web Client ID (safe for browser use; never store client secrets in frontend)
const GOOGLE_OAUTH_CLIENT_ID =
  (import.meta.env.VITE_GOOGLE_OAUTH_CLIENT_ID as string | undefined)?.trim() ||
  '1034008890434-6sk75qvbjqruqo6il35m7ssi1p1b9pdn.apps.googleusercontent.com';

export interface AuthUserProfile {
  sub: string;
  email: string;
  displayName: string;
  photoURL?: string;
}

export type AuthStorageMode = 'session-tab' | 'memory-only';

export interface AuthSessionInfo {
  issuedAt: number;
  expiresAt: number;
  remainingMs: number;
  expiringSoon: boolean;
  storageMode: AuthStorageMode;
  sessionType: 'app-10h' | 'google-1h';
  googleRemainingMs: number;
  googleExpired: boolean;
}

interface GoogleTokenResponse {
  access_token?: string;
  expires_in?: number | string;
  error?: string;
  error_description?: string;
}

interface GoogleTokenClient {
  requestAccessToken: (overrideConfig?: { prompt?: string }) => void;
}

declare global {
  interface Window {
    google?: {
      accounts?: {
        oauth2?: {
          initTokenClient: (config: {
            client_id: string;
            scope: string;
            callback: (response: GoogleTokenResponse) => void;
            error_callback?: (err: { type?: string; message?: string }) => void;
          }) => GoogleTokenClient;
          revoke?: (token: string, done?: () => void) => void;
        };
      };
    };
  }
}

const DEFAULT_TOKEN_TTL_MS = 55 * 60 * 1000;
const EXPIRING_SOON_WINDOW_MS = 5 * 60 * 1000;
const SAFETY_BUFFER_MS = 5 * 60 * 1000;
const SESSION_STORAGE_KEY = 'sales_agent_auth_session_v1';
const STORAGE_MODE_KEY = 'sales_agent_auth_memory_mode';

interface StoredSession {
  accessToken: string;
  issuedAt: number;
  expiresAt: number;
  user: AuthUserProfile;
}

// Active OAuth access token in JS memory; never written to localStorage
let cachedSession: StoredSession | null = null;
// Server-signed 10-hour app session token strictly in JS memory (never written to web storage)
let appSession: {
  token: string;
  issuedAt: number;
  expiresAt: number;
  user: AuthUserProfile;
} | null = null;
let cleanupRegistered = false;

export const getAuthStorageMode = (): AuthStorageMode => {
  if (typeof window === 'undefined') return 'memory-only';
  try {
    const saved = window.localStorage.getItem(STORAGE_MODE_KEY);
    return saved === 'memory-only' ? 'memory-only' : 'session-tab';
  } catch {
    return 'session-tab';
  }
};

function clearTabStorage() {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(SESSION_STORAGE_KEY);
  } catch {
    // Ignore storage access restrictions
  }
}

function writeTabStorage(session: StoredSession | null) {
  if (typeof window === 'undefined') return;
  if (!session || getAuthStorageMode() !== 'session-tab') {
    clearTabStorage();
    return;
  }
  try {
    window.sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
  } catch {
    // Ignore storage quota or sandbox errors; JS memory still holds session
  }
}

function readTabStorage(): StoredSession | null {
  if (typeof window === 'undefined' || getAuthStorageMode() !== 'session-tab') {
    return null;
  }
  try {
    const raw = window.sessionStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredSession>;
    if (
      typeof parsed.accessToken !== 'string' ||
      parsed.accessToken.length < 10 ||
      typeof parsed.issuedAt !== 'number' ||
      typeof parsed.expiresAt !== 'number' ||
      !parsed.user ||
      typeof parsed.user.sub !== 'string' ||
      typeof parsed.user.email !== 'string'
    ) {
      clearTabStorage();
      return null;
    }
    if (Date.now() >= parsed.expiresAt) {
      clearTabStorage();
      return null;
    }
    return {
      accessToken: parsed.accessToken,
      issuedAt: parsed.issuedAt,
      expiresAt: parsed.expiresAt,
      user: {
        sub: parsed.user.sub,
        email: parsed.user.email,
        displayName: parsed.user.displayName || parsed.user.email,
        photoURL: parsed.user.photoURL,
      },
    };
  } catch {
    clearTabStorage();
    return null;
  }
}

export const setAuthStorageMode = (mode: AuthStorageMode) => {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_MODE_KEY, mode);
  } catch {
    // Ignore storage restrictions
  }
  if (mode === 'memory-only') {
    clearTabStorage();
  } else {
    writeTabStorage(getValidSession());
  }
};

function registerMemoryCleanup() {
  if (cleanupRegistered || typeof window === 'undefined') return;
  cleanupRegistered = true;
  window.addEventListener('pagehide', (event) => {
    if (!event.persisted && getAuthStorageMode() === 'memory-only') {
      cachedSession = null;
      clearTabStorage();
    }
  });
}

function getValidSession(): StoredSession | null {
  if (!cachedSession) {
    cachedSession = readTabStorage();
  }
  if (!cachedSession) return null;
  if (Date.now() >= cachedSession.expiresAt) {
    cachedSession = null;
    clearTabStorage();
    return null;
  }
  return cachedSession;
}

function waitForGsi(timeoutMs = 8000): Promise<void> {
  return new Promise((resolve, reject) => {
    if (window.google?.accounts?.oauth2) {
      resolve();
      return;
    }
    const started = Date.now();
    const timer = window.setInterval(() => {
      if (window.google?.accounts?.oauth2) {
        window.clearInterval(timer);
        resolve();
        return;
      }
      if (Date.now() - started >= timeoutMs) {
        window.clearInterval(timer);
        reject(
          new Error(
            'Google Sign-In script did not finish loading. Please check your connection and try again.'
          )
        );
      }
    }, 100);
  });
}

async function fetchGoogleProfile(accessToken: string): Promise<AuthUserProfile> {
  const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) {
    throw new Error('Could not read your Google profile. Please try signing in again.');
  }
  const data = (await res.json()) as {
    sub?: string;
    email?: string;
    name?: string;
    picture?: string;
  };
  if (!data.sub || !data.email) {
    throw new Error('Incomplete Google account profile returned.');
  }
  return {
    sub: data.sub,
    email: data.email,
    displayName: data.name || data.email,
    photoURL: data.picture,
  };
}

function setSession(accessToken: string, expiresInSeconds: number | undefined, user: AuthUserProfile) {
  const now = Date.now();
  const rawTtl =
    expiresInSeconds && Number.isFinite(expiresInSeconds) && expiresInSeconds > 60
      ? expiresInSeconds * 1000 - SAFETY_BUFFER_MS
      : DEFAULT_TOKEN_TTL_MS;
  const safeTtl = Math.max(60_000, Math.min(rawTtl, 2 * 60 * 60 * 1000));
  cachedSession = {
    accessToken,
    issuedAt: now,
    expiresAt: now + safeTtl,
    user,
  };
  writeTabStorage(cachedSession);
}

async function requestGoogleToken(prompt: string): Promise<{
  user: AuthUserProfile;
  accessToken: string;
}> {
  registerMemoryCleanup();
  await waitForGsi();
  const oauth2 = window.google?.accounts?.oauth2;
  if (!oauth2) {
    throw new Error('Google Sign-In is unavailable in this browser.');
  }

  const tokenResp = await new Promise<GoogleTokenResponse>((resolve, reject) => {
    const client = oauth2.initTokenClient({
      client_id: GOOGLE_OAUTH_CLIENT_ID,
      scope: WORKSPACE_SCOPES.join(' '),
      callback: (resp) => {
        if (resp.error) {
          reject(
            new Error(
              resp.error === 'access_denied'
                ? 'Google sign-in permission was denied.'
                : resp.error_description || resp.error
            )
          );
          return;
        }
        if (!resp.access_token) {
          reject(new Error('No Google access token was returned. Please try again.'));
          return;
        }
        resolve(resp);
      },
      error_callback: (err) => {
        const msg = err?.message || err?.type || 'Sign-in window was closed.';
        reject(new Error(msg.includes('popup') ? 'Sign-in popup was closed before completing.' : msg));
      },
    });
    client.requestAccessToken({ prompt });
  });

  const accessToken = tokenResp.access_token!;
  const expiresInSec =
    typeof tokenResp.expires_in === 'string'
      ? Number(tokenResp.expires_in)
      : tokenResp.expires_in;
  const user = await fetchGoogleProfile(accessToken);
  setSession(accessToken, expiresInSec, user);
  return { user, accessToken };
}

export const initAuth = (
  onAuthSuccess: (user: AuthUserProfile, token: string) => void,
  onAuthFailure: () => void
) => {
  registerMemoryCleanup();
  const active = getValidSession();
  if (active) {
    onAuthSuccess(active.user, active.accessToken);
  } else {
    onAuthFailure();
  }
  return () => {};
};

export const googleSignIn = async (): Promise<{
  user: AuthUserProfile;
  accessToken: string;
}> => {
  return requestGoogleToken('select_account');
};

export const refreshGoogleAccessToken = async (): Promise<{
  user: AuthUserProfile;
  accessToken: string;
}> => {
  const previous = cachedSession;
  try {
    return await requestGoogleToken('');
  } catch (err) {
    if (previous && Date.now() < previous.expiresAt) {
      cachedSession = previous;
      writeTabStorage(cachedSession);
    } else {
      cachedSession = null;
      clearTabStorage();
    }
    throw err;
  }
};

export const setAppSession = (
  token: string,
  issuedAt: number,
  expiresAt: number,
  user: AuthUserProfile
) => {
  appSession = { token, issuedAt, expiresAt, user };
};

export const getValidAppSession = () => {
  if (!appSession) return null;
  if (Date.now() >= appSession.expiresAt) {
    appSession = null;
    return null;
  }
  return appSession;
};

export const exchangeGoogleTokenForAppSession = async (
  googleAccessToken: string,
  fallbackUser: AuthUserProfile
): Promise<{ appToken: string; issuedAt: number; expiresAt: number } | null> => {
  try {
    const res = await fetch('/api/auth/session', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${googleAccessToken}`,
      },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      appToken?: string;
      issuedAt?: number;
      expiresAt?: number;
      user?: { sub?: string; email?: string; name?: string };
    };
    if (!data.appToken || typeof data.issuedAt !== 'number' || typeof data.expiresAt !== 'number') {
      return null;
    }
    setAppSession(data.appToken, data.issuedAt, data.expiresAt, {
      sub: data.user?.sub || fallbackUser.sub,
      email: data.user?.email || fallbackUser.email,
      displayName: data.user?.name || fallbackUser.displayName,
      photoURL: fallbackUser.photoURL,
    });
    return { appToken: data.appToken, issuedAt: data.issuedAt, expiresAt: data.expiresAt };
  } catch {
    return null;
  }
};

export const getAccessToken = (): string | null => getValidSession()?.accessToken ?? null;

export const isTokenExpiringSoon = (): boolean => {
  const activeApp = getValidAppSession();
  if (activeApp) {
    return activeApp.expiresAt - Date.now() <= EXPIRING_SOON_WINDOW_MS;
  }
  const active = getValidSession();
  if (!active) return true;
  return active.expiresAt - Date.now() <= EXPIRING_SOON_WINDOW_MS;
};

export const getSessionInfo = (): AuthSessionInfo | null => {
  const activeGoogle = getValidSession();
  const activeApp = getValidAppSession();
  const googleRemainingMs = activeGoogle ? Math.max(0, activeGoogle.expiresAt - Date.now()) : 0;

  if (activeApp) {
    const remainingMs = Math.max(0, activeApp.expiresAt - Date.now());
    return {
      issuedAt: activeApp.issuedAt,
      expiresAt: activeApp.expiresAt,
      remainingMs,
      expiringSoon: remainingMs <= EXPIRING_SOON_WINDOW_MS,
      storageMode: getAuthStorageMode(),
      sessionType: 'app-10h',
      googleRemainingMs,
      googleExpired: googleRemainingMs <= 0,
    };
  }

  if (!activeGoogle) return null;
  return {
    issuedAt: activeGoogle.issuedAt,
    expiresAt: activeGoogle.expiresAt,
    remainingMs: googleRemainingMs,
    expiringSoon: googleRemainingMs <= EXPIRING_SOON_WINDOW_MS,
    storageMode: getAuthStorageMode(),
    sessionType: 'google-1h',
    googleRemainingMs,
    googleExpired: false,
  };
};

export const clearAccessToken = () => {
  cachedSession = null;
  appSession = null;
  clearTabStorage();
};

export const logout = async () => {
  const token = cachedSession?.accessToken || readTabStorage()?.accessToken;
  cachedSession = null;
  appSession = null;
  clearTabStorage();
  if (token && window.google?.accounts?.oauth2?.revoke) {
    await new Promise<void>((resolve) => {
      window.google!.accounts!.oauth2!.revoke!(token, () => resolve());
    });
  }
};
