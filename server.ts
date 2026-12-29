import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import express from 'express';
import nodemailer from 'nodemailer';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { GoogleGenAI } from '@google/genai';
import { z } from 'zod';
import {
  appendAssistantMessage,
  clearAssistantMessages,
  deleteStoredFile,
  getLocalDb,
  getStorageSummary,
  getStoredFileForDownload,
  listAssistantMessages,
  listStoredFiles,
  listUnprocessedInboundMessages,
  loadWorkspaceFromDb,
  markInboundMessagesProcessed,
  MAX_UPLOAD_BYTES,
  saveStoredFile,
  saveWorkspaceToDb,
  storeInboundMessage,
} from './server/localStore';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

function cleanSecret(raw: string | undefined): string {
  if (!raw) return '';
  let value = raw.trim();
  if (
    (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
    (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
  ) {
    value = value.slice(1, -1).trim();
  }
  return value;
}

function isPlaceholderSecret(value: string): boolean {
  if (!value) return true;
  return /^(MY_|YOUR_|REPLACE_|PLACEHOLDER|CHANGE_ME|<)/i.test(value);
}

function cleanBearerToken(raw: string | undefined): string {
  let value = cleanSecret(raw);
  if (/^bearer\s+/i.test(value)) {
    value = value.replace(/^bearer\s+/i, '').trim();
  }
  // Remove accidental newlines/spaces inserted during copy-paste
  return value.replace(/\s+/g, '');
}

function cleanSmtpPassword(raw: string | undefined): string {
  // Google displays 16-char app passwords in 4-char space-separated groups
  return cleanSecret(raw).replace(/\s+/g, '');
}

function getUsableSecret(raw: string | undefined): string {
  const value = cleanSecret(raw);
  return isPlaceholderSecret(value) ? '' : value;
}

// Shared server-side Gemini client (never expose API keys to browser)
const geminiApiKey = getUsableSecret(process.env.GEMINI_API_KEY);
const ai = new GoogleGenAI({
  apiKey: geminiApiKey,
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

type ProviderId = 'gemini' | 'openai' | 'anthropic' | 'groq' | 'mistral' | 'openrouter';
type ThinkingLevel = 'minimal' | 'low' | 'medium' | 'high';

type ProviderDefinition = {
  id: ProviderId;
  name: string;
  envVar: string;
  models: string[];
  supportsLiveSearch: boolean;
  getKey: () => string;
};

const PROVIDER_DEFS: ProviderDefinition[] = [
  {
    id: 'gemini',
    name: 'Google Gemini',
    envVar: 'GEMINI_API_KEY',
    models: ['gemini-helium', 'gemini-3.5-flash-lite'],
    supportsLiveSearch: true,
    getKey: () => getUsableSecret(process.env.GEMINI_API_KEY),
  },
  {
    id: 'openai',
    name: 'OpenAI',
    envVar: 'OPENAI_API_KEY',
    models: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini'],
    supportsLiveSearch: false,
    getKey: () => getUsableSecret(process.env.OPENAI_API_KEY),
  },
  {
    id: 'anthropic',
    name: 'Anthropic Claude',
    envVar: 'ANTHROPIC_API_KEY',
    models: ['claude-3-5-haiku-latest', 'claude-3-5-sonnet-latest'],
    supportsLiveSearch: false,
    getKey: () => getUsableSecret(process.env.ANTHROPIC_API_KEY),
  },
  {
    id: 'groq',
    name: 'Groq',
    envVar: 'GROQ_API_KEY',
    models: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant'],
    supportsLiveSearch: false,
    getKey: () => getUsableSecret(process.env.GROQ_API_KEY),
  },
  {
    id: 'mistral',
    name: 'Mistral AI',
    envVar: 'MISTRAL_API_KEY',
    models: ['mistral-small-latest', 'mistral-large-latest'],
    supportsLiveSearch: false,
    getKey: () => getUsableSecret(process.env.MISTRAL_API_KEY),
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    envVar: 'OPENROUTER_API_KEY',
    models: ['meta-llama/llama-3.3-70b-instruct', 'openai/gpt-4o-mini', 'anthropic/claude-3.5-haiku'],
    supportsLiveSearch: false,
    getKey: () => getUsableSecret(process.env.OPENROUTER_API_KEY),
  },
];

const PROVIDER_MAP = new Map<ProviderId, ProviderDefinition>(
  PROVIDER_DEFS.map((p) => [p.id, p])
);

const ALLOWED_THINKING_LEVELS = new Set(['minimal', 'low', 'medium', 'high']);

type AuthUser = {
  sub: string;
  email: string;
  name?: string;
};

type AuthenticatedRequest = express.Request & {
  accessToken?: string;
  appSession?: { jti: string; iat: number; exp: number };
  authUser?: AuthUser;
};

const APP_SESSION_TTL_MS = 10 * 60 * 60 * 1000;
const APP_SESSION_PREFIX = 'sa1.';
const APP_SESSION_SECRET =
  getUsableSecret(process.env.APP_SESSION_SECRET) || crypto.randomBytes(32).toString('hex');
const revokedSessionIds = new Map<string, number>();

const TOKEN_CACHE_TTL_MS = 2 * 60 * 1000;
const TOKEN_CACHE_MAX_ENTRIES = 200;
const tokenCache = new Map<string, { user: AuthUser; cachedAt: number; expiresAt: number }>();

function pruneTokenCache(now = Date.now()): void {
  for (const [key, entry] of tokenCache.entries()) {
    if (entry.expiresAt <= now) {
      tokenCache.delete(key);
    }
  }
  for (const [jti, exp] of revokedSessionIds.entries()) {
    if (exp <= now) {
      revokedSessionIds.delete(jti);
    }
  }
}

const tokenPruneTimer = setInterval(() => {
  pruneTokenCache();
}, 60 * 1000);
tokenPruneTimer.unref();

function mintAppSessionToken(user: AuthUser): {
  appToken: string;
  issuedAt: number;
  expiresAt: number;
} {
  const issuedAt = Date.now();
  const expiresAt = issuedAt + APP_SESSION_TTL_MS;
  const payload = {
    jti: crypto.randomUUID(),
    sub: user.sub,
    email: user.email,
    name: user.name || '',
    iat: issuedAt,
    exp: expiresAt,
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', APP_SESSION_SECRET)
    .update(`${APP_SESSION_PREFIX}${encodedPayload}`)
    .digest('base64url');
  return {
    appToken: `${APP_SESSION_PREFIX}${encodedPayload}.${sig}`,
    issuedAt,
    expiresAt,
  };
}

function verifyAppSessionToken(token: string): {
  jti: string;
  user: AuthUser;
  iat: number;
  exp: number;
} | null {
  if (!token.startsWith(APP_SESSION_PREFIX)) return null;
  const rest = token.slice(APP_SESSION_PREFIX.length);
  const dotIdx = rest.indexOf('.');
  if (dotIdx <= 0) return null;
  const encodedPayload = rest.slice(0, dotIdx);
  const providedSig = rest.slice(dotIdx + 1);
  if (!encodedPayload || !providedSig) return null;

  const expectedSig = crypto
    .createHmac('sha256', APP_SESSION_SECRET)
    .update(`${APP_SESSION_PREFIX}${encodedPayload}`)
    .digest('base64url');

  const providedBuf = Buffer.from(providedSig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (providedBuf.length !== expectedBuf.length) return null;
  if (!crypto.timingSafeEqual(providedBuf, expectedBuf)) return null;

  try {
    const payload = JSON.parse(
      Buffer.from(encodedPayload, 'base64url').toString('utf8')
    ) as {
      jti?: unknown;
      sub?: unknown;
      email?: unknown;
      name?: unknown;
      iat?: unknown;
      exp?: unknown;
    };
    if (
      typeof payload.jti !== 'string' ||
      typeof payload.sub !== 'string' ||
      typeof payload.email !== 'string' ||
      typeof payload.iat !== 'number' ||
      typeof payload.exp !== 'number'
    ) {
      return null;
    }
    if (Date.now() >= payload.exp) return null;
    if (revokedSessionIds.has(payload.jti)) return null;
    return {
      jti: payload.jti,
      user: {
        sub: payload.sub,
        email: payload.email,
        name: typeof payload.name === 'string' ? payload.name : undefined,
      },
      iat: payload.iat,
      exp: payload.exp,
    };
  } catch {
    return null;
  }
}

function getGoogleAccessTokenHeader(req: express.Request): string | null {
  const raw = req.headers['x-google-access-token'];
  const headerVal = Array.isArray(raw) ? raw[0] : raw;
  const trimmed = typeof headerVal === 'string' ? headerVal.trim() : '';
  return trimmed.length > 10 ? trimmed : null;
}

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function getBearerToken(req: express.Request): string | null {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return null;
  }
  const token = authHeader.slice(7).trim();
  return token.length > 10 ? token : null;
}

async function verifyGoogleBearerToken(token: string): Promise<
  | { ok: true; user: AuthUser }
  | { ok: false; status: 401 | 503; error: string }
> {
  const key = hashToken(token);
  const now = Date.now();
  const cached = tokenCache.get(key);
  if (cached && cached.expiresAt > now) {
    return { ok: true, user: cached.user };
  }
  if (cached) {
    tokenCache.delete(key);
  }

  try {
    const userRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!userRes.ok) {
      tokenCache.delete(key);
      return {
        ok: false,
        status: 401,
        error: 'Your Google session has expired. Please sign in again.',
      };
    }
    const data = (await userRes.json()) as { sub?: string; email?: string; name?: string };
    if (!data.sub || !data.email) {
      return {
        ok: false,
        status: 401,
        error: 'Unable to verify Google account identity.',
      };
    }
    const user: AuthUser = { sub: data.sub, email: data.email, name: data.name };
    pruneTokenCache(now);
    tokenCache.set(key, { user, cachedAt: now, expiresAt: now + TOKEN_CACHE_TTL_MS });
    while (tokenCache.size > TOKEN_CACHE_MAX_ENTRIES) {
      const oldestKey = tokenCache.keys().next().value;
      if (!oldestKey) break;
      tokenCache.delete(oldestKey);
    }
    return { ok: true, user };
  } catch (err) {
    console.error('Auth verification failed:', err instanceof Error ? err.message : 'unknown');
    return {
      ok: false,
      status: 503,
      error: 'Unable to verify Google sign-in right now. Please try again.',
    };
  }
}

async function requireGoogleAuth(
  req: AuthenticatedRequest,
  res: express.Response,
  next: express.NextFunction
): Promise<void> {
  const token = getBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Authentication required. Please sign in with Google.' });
    return;
  }

  // Prefer signed 10-hour app session token when presented
  if (token.startsWith(APP_SESSION_PREFIX)) {
    const verifiedSession = verifyAppSessionToken(token);
    if (!verifiedSession) {
      res.status(401).json({ error: 'Your 10-hour app session expired. Please sign in again.' });
      return;
    }
    req.authUser = verifiedSession.user;
    req.appSession = {
      jti: verifiedSession.jti,
      iat: verifiedSession.iat,
      exp: verifiedSession.exp,
    };
    req.accessToken = getGoogleAccessTokenHeader(req) || undefined;
    next();
    return;
  }

  // Backwards-compatible Google Bearer token verification
  const result = await verifyGoogleBearerToken(token);
  if (!result.ok) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  req.accessToken = token;
  req.authUser = result.user;
  next();
}

function requireGoogleWorkspaceToken(
  req: AuthenticatedRequest,
  res: express.Response,
  next: express.NextFunction
): void {
  if (!req.accessToken) {
    res.status(401).json({
      error:
        'Your Google Calendar/Meet access expired (1-hour Google limit). Click Reconnect Google to refresh without signing out.',
      googleAuthRequired: true,
    });
    return;
  }
  next();
}

function isBlockedIp(ip: string): boolean {
  const lower = ip.toLowerCase().replace(/^\[|\]$/g, '');
  if (lower === '::1' || lower === '::') return true;
  if (lower.startsWith('::ffff:')) {
    return isBlockedIp(lower.slice(7));
  }
  const ipVersion = net.isIP(lower);
  if (ipVersion === 4) {
    const parts = lower.split('.').map(Number);
    if (parts[0] === 10) return true;
    if (parts[0] === 127) return true;
    if (parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
    if (parts[0] >= 224) return true;
  }
  if (ipVersion === 6) {
    if (lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80:')) {
      return true;
    }
  }
  return false;
}

function isPrivateOrBlockedHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower === 'metadata.google.internal' ||
    lower === '0.0.0.0' ||
    lower === '::1'
  ) {
    return true;
  }
  if (net.isIP(lower) !== 0) {
    return isBlockedIp(lower);
  }
  return false;
}

async function validatePublicUrl(
  rawUrl: string,
  checkDns = false
): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  const trimmed = rawUrl.trim();
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    return { ok: false, error: 'Please enter a valid URL (for example, https://example.com).' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Only http:// and https:// URLs are supported.' };
  }
  if (!parsed.hostname || !parsed.hostname.includes('.')) {
    return { ok: false, error: 'Please enter a public domain with a valid extension.' };
  }
  if (isPrivateOrBlockedHost(parsed.hostname)) {
    return { ok: false, error: 'Local or private network URLs are not permitted.' };
  }
  if (checkDns) {
    try {
      const addresses = await dns.lookup(parsed.hostname, { all: true });
      if (!addresses.length || addresses.some((entry) => isBlockedIp(entry.address))) {
        return { ok: false, error: 'This hostname resolves to a restricted network address.' };
      }
    } catch {
      return { ok: false, error: 'Could not resolve that hostname. Please check the URL.' };
    }
  }
  return { ok: true, url: parsed.toString() };
}

async function fetchPublicPageText(url: string): Promise<string> {
  const check = await validatePublicUrl(url, true);
  if (!check.ok) {
    throw new Error(check.error);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(check.url, {
      signal: controller.signal,
      redirect: 'manual',
      headers: {
        'User-Agent': 'SalesAgentBot/1.0 (+business-website-analysis)',
        Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9',
      },
    });
    if (!res.ok) {
      throw new Error(`Website responded with status ${res.status}.`);
    }
    const raw = await res.text();
    const cleaned = raw
      .slice(0, 250_000)
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/\s+/g, ' ')
      .trim();
    return cleaned.slice(0, 14_000);
  } finally {
    clearTimeout(timer);
  }
}

interface ExtractedWebsiteContacts {
  emails: string[];
  phones: string[];
  whatsappNumber: string;
  socials: {
    linkedin?: string;
    instagram?: string;
    facebook?: string;
    x?: string;
    youtube?: string;
    github?: string;
  };
  checkedPages: string[];
  auditWeaknesses?: string[];
  auditSummary?: string;
}

function safeHttpUrl(val: unknown): string {
  if (typeof val !== 'string') return '';
  const trimmed = val.trim();
  if (!trimmed) return '';
  try {
    const u = new URL(trimmed);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : '';
  } catch {
    return '';
  }
}

function isLikelyRealEmail(email: string): boolean {
  const lower = email.toLowerCase().trim();
  if (!lower || lower.length > 120 || !/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,12}$/i.test(lower)) {
    return false;
  }
  const [local, domain] = lower.split('@');
  if (!local || !domain) return false;
  if (
    /^(noreply|no-reply|donotreply|do-not-reply|mailer-daemon|postmaster|example|test|user|name|yourname|email|abuse)$/.test(
      local
    )
  ) {
    return false;
  }
  if (
    /(example\.(com|org|net)|domain\.com|yourdomain\.com|email\.com|sentry\.io|wixpress\.com|wix\.com|squarespace\.com|cloudflare\.com|googleapis\.com|googleusercontent\.com|schema\.org|w3\.org)$/i.test(
      domain
    )
  ) {
    return false;
  }
  if (/\.(png|jpe?g|gif|svg|webp|ico|css|js|woff2?|ttf|eot|pdf|zip)$/i.test(domain)) {
    return false;
  }
  return true;
}

function normalizePhoneCandidate(raw: string): string {
  const cleaned = raw.trim().replace(/^tel:/i, '').split(/[?;]/)[0].trim();
  const digits = cleaned.replace(/[^\d]/g, '');
  if (digits.length < 7 || digits.length > 15) return '';
  if (/^0+$/.test(digits) || /^(\d)\1{6,}$/.test(digits)) return '';
  if (/^(19|20)\d{6}$/.test(digits)) return ''; // Likely YYYYMMDD date
  return cleaned.startsWith('+') ? `+${digits}` : cleaned.replace(/\s+/g, ' ').slice(0, 28);
}

function classifySocialUrl(rawUrl: string): {
  key: keyof ExtractedWebsiteContacts['socials'];
  url: string;
} | null {
  const safe = safeHttpUrl(rawUrl);
  if (!safe) return null;
  let parsed: URL;
  try {
    parsed = new URL(safe);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  const path = parsed.pathname.toLowerCase();
  if (!path || path === '/' || path.length < 2) return null;
  if (/(share|sharer|intent|dialog|login|signup|signin|privacy|terms|policy|help|explore|hashtag)/i.test(path)) {
    return null;
  }
  const cleanUrl = `${parsed.protocol}//${parsed.hostname}${parsed.pathname.replace(/\/+$/, '')}`;
  if (host === 'linkedin.com' || host.endsWith('.linkedin.com')) {
    if (/^\/(company|in|school)\/[^/]+/i.test(parsed.pathname)) {
      return { key: 'linkedin', url: cleanUrl };
    }
    return null;
  }
  if (host === 'instagram.com') {
    if (/^\/(p|reel|reels|stories|explore)\//i.test(parsed.pathname)) return null;
    return { key: 'instagram', url: cleanUrl };
  }
  if (host === 'facebook.com' || host === 'fb.com') {
    if (/^\/(plugins|tr|events|groups\/feed)/i.test(parsed.pathname)) return null;
    return { key: 'facebook', url: cleanUrl };
  }
  if (host === 'x.com' || host === 'twitter.com') {
    if (/^\/(home|search|i\/|status)/i.test(parsed.pathname)) return null;
    return { key: 'x', url: cleanUrl };
  }
  if (host === 'youtube.com' || host === 'm.youtube.com') {
    if (/^\/(@|channel\/|c\/|user\/)[^/]+/i.test(parsed.pathname)) {
      return { key: 'youtube', url: cleanUrl };
    }
    return null;
  }
  if (host === 'github.com') {
    if (/^\/[a-z0-9_.-]+(\/)?$/i.test(parsed.pathname)) {
      return { key: 'github', url: cleanUrl };
    }
    return null;
  }
  return null;
}

function extractContactsFromHtml(
  rawHtml: string,
  baseUrl: string
): {
  emails: string[];
  phones: string[];
  whatsappNumber: string;
  socials: ExtractedWebsiteContacts['socials'];
  contactLinks: string[];
} {
  const truncated = rawHtml.slice(0, 300_000);
  const noScripts = truncated
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');

  const emailSet = new Set<string>();
  const phoneSet = new Set<string>();
  let whatsappNumber = '';
  const socials: ExtractedWebsiteContacts['socials'] = {};
  const contactLinkSet = new Set<string>();

  let baseOrigin = '';
  try {
    baseOrigin = new URL(baseUrl).origin;
  } catch {
    baseOrigin = '';
  }

  // Scan href attributes
  const hrefRegex = /href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;
  let match: RegExpExecArray | null;
  while ((match = hrefRegex.exec(noScripts)) !== null) {
    const rawHref = (match[1] ?? match[2] ?? match[3] ?? '').trim().replace(/&amp;/gi, '&');
    if (!rawHref) continue;

    if (/^mailto:/i.test(rawHref)) {
      const candidate = decodeURIComponent(rawHref.replace(/^mailto:/i, '').split('?')[0] || '')
        .trim()
        .toLowerCase();
      if (isLikelyRealEmail(candidate)) emailSet.add(candidate);
      continue;
    }

    if (/^tel:/i.test(rawHref)) {
      const candidate = normalizePhoneCandidate(decodeURIComponent(rawHref));
      if (candidate) phoneSet.add(candidate);
      continue;
    }

    // Resolve relative URLs for same-origin contact/about discovery
    let resolved = rawHref;
    if (baseOrigin && rawHref.startsWith('/') && !rawHref.startsWith('//')) {
      resolved = `${baseOrigin}${rawHref}`;
    }

    if (/wa\.me\/(\d{7,15})/i.test(resolved)) {
      const waDigits = resolved.match(/wa\.me\/(\d{7,15})/i)?.[1] || '';
      if (waDigits && !whatsappNumber) whatsappNumber = `+${waDigits}`;
      continue;
    }
    if (/whatsapp\.com\/send/i.test(resolved)) {
      const waDigits = resolved.match(/[?&]phone=(\+?[\d]{7,15})/i)?.[1] || '';
      if (waDigits && !whatsappNumber) {
        whatsappNumber = waDigits.startsWith('+') ? waDigits : `+${waDigits}`;
      }
      continue;
    }

    const social = classifySocialUrl(resolved);
    if (social && !socials[social.key]) {
      socials[social.key] = social.url;
      continue;
    }

    if (baseOrigin && resolved.startsWith(baseOrigin)) {
      try {
        const u = new URL(resolved);
        if (
          /\/(contact|contact-us|contactus|reach-us|get-in-touch|about|about-us|connect)\/?$/i.test(
            u.pathname
          ) &&
          !u.pathname.includes('.') &&
          u.toString() !== baseUrl
        ) {
          contactLinkSet.add(`${u.origin}${u.pathname}`);
        }
      } catch {
        // Ignore malformed relative href
      }
    }
  }

  // Scan visible text for plain emails & phone numbers
  const visibleText = noScripts
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&#64;/g, '@')
    .replace(/\s+/g, ' ');

  const emailMatches = visibleText.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,12}/g) || [];
  for (const rawEmail of emailMatches) {
    const clean = rawEmail.toLowerCase().trim();
    if (isLikelyRealEmail(clean)) {
      emailSet.add(clean);
      if (emailSet.size >= 6) break;
    }
  }

  const phoneMatches =
    visibleText.match(/(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,5}\)[\s.-]?)?\d{3,5}[\s.-]\d{3,5}(?:[\s.-]\d{2,5})?/g) ||
    [];
  for (const rawPhone of phoneMatches) {
    const normalized = normalizePhoneCandidate(rawPhone);
    if (normalized) {
      phoneSet.add(normalized);
      if (phoneSet.size >= 4) break;
    }
  }

  return {
    emails: Array.from(emailSet).slice(0, 6),
    phones: Array.from(phoneSet).slice(0, 4),
    whatsappNumber,
    socials,
    contactLinks: Array.from(contactLinkSet).slice(0, 3),
  };
}

async function fetchPublicPageHtml(url: string, timeoutMs = 5500): Promise<string | null> {
  const check = await validatePublicUrl(url, true);
  if (!check.ok) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(check.url, {
      signal: controller.signal,
      redirect: 'manual',
      headers: {
        'User-Agent': 'SalesAgentBot/1.0 (+public-contact-enrichment)',
        Accept: 'text/html,application/xhtml+xml;q=0.9',
      },
    });
    if (!res.ok) return null;
    const contentType = res.headers.get('content-type') || '';
    if (contentType && !/(html|xhtml|text\/plain)/i.test(contentType)) {
      return null;
    }
    const text = await res.text();
    return text.slice(0, 300_000);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function extractContactsFromWebsite(websiteUrl: string): Promise<ExtractedWebsiteContacts> {
  const check = await validatePublicUrl(websiteUrl, true);
  const result: ExtractedWebsiteContacts = {
    emails: [],
    phones: [],
    whatsappNumber: '',
    socials: {},
    checkedPages: [],
  };
  if (!check.ok) return result;

  const emailSet = new Set<string>();
  const phoneSet = new Set<string>();
  const mergeFound = (found: ReturnType<typeof extractContactsFromHtml>) => {
    found.emails.forEach((e) => emailSet.add(e));
    found.phones.forEach((p) => phoneSet.add(p));
    if (!result.whatsappNumber && found.whatsappNumber) {
      result.whatsappNumber = found.whatsappNumber;
    }
    (Object.keys(found.socials) as Array<keyof ExtractedWebsiteContacts['socials']>).forEach(
      (key) => {
        if (!result.socials[key] && found.socials[key]) {
          result.socials[key] = found.socials[key];
        }
      }
    );
  };

  let origin = '';
  try {
    origin = new URL(check.url).origin;
  } catch {
    return result;
  }

  const auditStartMs = Date.now();
  const homeHtml = await fetchPublicPageHtml(check.url, 5500);
  const homeLoadMs = Date.now() - auditStartMs;
  result.checkedPages.push(check.url);
  const candidateSubpages: string[] = [];
  if (homeHtml) {
    const parsedHome = extractContactsFromHtml(homeHtml, check.url);
    mergeFound(parsedHome);
    candidateSubpages.push(...parsedHome.contactLinks);
  }

  const needsMoreContacts =
    emailSet.size === 0 ||
    (phoneSet.size === 0 && !result.whatsappNumber) ||
    Object.keys(result.socials).length === 0;

  if (needsMoreContacts && origin) {
    const fallbacks = [`${origin}/contact`, `${origin}/contact-us`, `${origin}/about`];
    const uniqueSubpages = Array.from(new Set([...candidateSubpages, ...fallbacks]))
      .filter((u) => u !== check.url)
      .slice(0, 2);
    for (const subUrl of uniqueSubpages) {
      const html = await fetchPublicPageHtml(subUrl, 4000);
      if (!html) continue;
      result.checkedPages.push(subUrl);
      mergeFound(extractContactsFromHtml(html, subUrl));
      if (emailSet.size > 0 && (phoneSet.size > 0 || result.whatsappNumber)) {
        break;
      }
    }
  }

  result.emails = Array.from(emailSet).slice(0, 6);
  result.phones = Array.from(phoneSet).slice(0, 4);

  // Digital weakness audit for concrete, high-trust pitch angles
  const weaknesses: string[] = [];
  if (!/^https:\/\//i.test(check.url)) {
    weaknesses.push('Website is not using secure HTTPS (SSL missing or insecure HTTP).');
  }
  if (!homeHtml) {
    weaknesses.push('Website could not be reached or timed out during our check.');
  } else {
    if (homeLoadMs > 2800) {
      weaknesses.push(`Slow page response (${(homeLoadMs / 1000).toFixed(1)}s initial load).`);
    }
    if (!/<meta[^>]+name=["']viewport["']/i.test(homeHtml)) {
      weaknesses.push('Missing mobile viewport setup (may look cramped on phones).');
    }
    if (!/<title>[^<]{5,}<\/title>/i.test(homeHtml)) {
      weaknesses.push('Missing or very short page title tag (hurts Google Search rankings).');
    }
    if (!/<meta[^>]+name=["']description["'][^>]+content=["'][^"']{15,}/i.test(homeHtml)) {
      weaknesses.push('Missing SEO meta description (weak search engine click-through).');
    }
    if (!result.whatsappNumber && !/wa\.me|api\.whatsapp\.com/i.test(homeHtml)) {
      weaknesses.push('No WhatsApp quick-chat button detected for instant lead capture.');
    }
    if (!/\b(book a call|get a quote|request a demo|free consultation|schedule now|enquire now)\b/i.test(homeHtml)) {
      weaknesses.push('No prominent booking/quote call-to-action spotted on the homepage.');
    }
    if (Object.keys(result.socials).length === 0) {
      weaknesses.push('No social media links detected on the website (missed brand trust & remarketing).');
    }
  }
  result.auditWeaknesses = weaknesses.slice(0, 5);
  result.auditSummary =
    weaknesses.length > 0
      ? `Found ${weaknesses.length} digital growth gap(s) to highlight in outreach.`
      : 'Website fundamentals look solid — pitch growth, SEO, or paid Digital Marketing.';
  return result;
}

function findWebsiteServiceLabelServer(services: string[] | undefined): string {
  if (Array.isArray(services)) {
    const match = services.find((svc) =>
      /\b(web\s*(site|dev|development|design|app|application|portal)|website|frontend|full[\s-]?stack)\b/i.test(
        svc
      )
    );
    if (match?.trim()) return match.trim();
  }
  return 'Website Development';
}

function hasServerLeadContact(lead: {
  contactEmail?: string;
  secondaryEmails?: string[];
  phone?: string;
  whatsappNumber?: string;
}): boolean {
  if ((lead.contactEmail || '').trim()) return true;
  if (Array.isArray(lead.secondaryEmails) && lead.secondaryEmails.some((e) => (e || '').trim())) {
    return true;
  }
  if ((lead.phone || '').trim()) return true;
  if ((lead.whatsappNumber || '').trim()) return true;
  return false;
}

function classifyServerLead<
  T extends {
    website: string;
    contactEmail: string;
    secondaryEmails: string[];
    phone: string;
    whatsappNumber: string;
    fitReason: string;
    recommendedService?: string;
    serviceCategoryReason?: string;
  },
>(lead: T, services: string[] | undefined) {
  const hasWebsite = Boolean(safeHttpUrl(lead.website));
  const hasContact = hasServerLeadContact(lead);
  const existingService = (lead.recommendedService || '').trim();
  const existingReason = (lead.serviceCategoryReason || '').trim();
  const defaultService = services?.find((s) => s.trim())?.trim() || 'General Discovery';

  if (!hasWebsite && !hasContact) {
    return {
      isInvalid: true,
      needsWebsite: false,
      enrichmentStatus: 'invalid' as const,
      recommendedService: existingService,
      serviceCategoryReason:
        'Excluded because neither a website nor contact details were found.',
    };
  }
  if (!hasWebsite && hasContact) {
    return {
      isInvalid: false,
      needsWebsite: true,
      enrichmentStatus: 'contact-only' as const,
      recommendedService: findWebsiteServiceLabelServer(services),
      serviceCategoryReason:
        existingReason && /website/i.test(existingReason)
          ? existingReason
          : 'No website listed, but contact details are available — pitch website development.',
    };
  }
  if (hasWebsite && !hasContact) {
    return {
      isInvalid: false,
      needsWebsite: false,
      enrichmentStatus: 'website-only' as const,
      recommendedService: existingService || defaultService,
      serviceCategoryReason:
        existingReason ||
        'Website available; run website enrichment again or add contacts manually.',
    };
  }
  return {
    isInvalid: false,
    needsWebsite: false,
    enrichmentStatus: 'enriched' as const,
    recommendedService: existingService || defaultService,
    serviceCategoryReason:
      existingReason ||
      (lead.fitReason ? lead.fitReason : `Categorized for ${existingService || defaultService}.`),
  };
}

function mergeExtractedContactsIntoLead<
  T extends {
    contactEmail: string;
    secondaryEmails: string[];
    phone: string;
    whatsappNumber: string;
    socials: ExtractedWebsiteContacts['socials'];
  },
>(lead: T, extracted: ExtractedWebsiteContacts): { lead: T; foundCount: number } {
  let foundCount = 0;
  let contactEmail = (lead.contactEmail || '').trim();
  const secondarySet = new Set(
    (lead.secondaryEmails || []).map((e) => e.trim().toLowerCase()).filter(Boolean)
  );
  const primaryLower = contactEmail.toLowerCase();

  for (const email of extracted.emails) {
    const lower = email.toLowerCase();
    if (!contactEmail) {
      contactEmail = email;
      foundCount += 1;
    } else if (lower !== primaryLower && lower !== contactEmail.toLowerCase() && !secondarySet.has(lower)) {
      secondarySet.add(lower);
      foundCount += 1;
    }
  }

  let phone = (lead.phone || '').trim();
  if (!phone && extracted.phones.length > 0) {
    phone = extracted.phones[0];
    foundCount += 1;
  }

  let whatsappNumber = (lead.whatsappNumber || '').trim();
  if (!whatsappNumber && extracted.whatsappNumber) {
    whatsappNumber = extracted.whatsappNumber;
    foundCount += 1;
  }

  const socials = { ...(lead.socials || {}) };
  (Object.keys(extracted.socials) as Array<keyof ExtractedWebsiteContacts['socials']>).forEach(
    (key) => {
      if (!socials[key] && extracted.socials[key]) {
        socials[key] = extracted.socials[key];
        foundCount += 1;
      }
    }
  );

  return {
    lead: {
      ...lead,
      contactEmail,
      secondaryEmails: Array.from(secondarySet).slice(0, 5),
      phone,
      whatsappNumber,
      socials,
    },
    foundCount,
  };
}

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

function extractJsonObject<T>(rawText: string | undefined): T | null {
  if (!rawText) return null;
  let cleaned = rawText.trim();
  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch) {
    cleaned = fenceMatch[1].trim();
  }
  try {
    return JSON.parse(cleaned) as T;
  } catch {
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      try {
        return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1)) as T;
      } catch {
        return null;
      }
    }
    return null;
  }
}

function extractUrlCitations(steps: unknown[] | undefined): Array<{ url: string; title?: string }> {
  const seen = new Set<string>();
  const sources: Array<{ url: string; title?: string }> = [];
  if (!Array.isArray(steps)) return sources;
  for (const step of steps) {
    if (
      step &&
      typeof step === 'object' &&
      'type' in step &&
      (step as { type?: string }).type === 'model_output' &&
      'content' in step &&
      Array.isArray((step as { content?: unknown[] }).content)
    ) {
      for (const block of (step as { content: unknown[] }).content) {
        if (
          block &&
          typeof block === 'object' &&
          'type' in block &&
          (block as { type?: string }).type === 'text' &&
          'annotations' in block &&
          Array.isArray((block as { annotations?: unknown[] }).annotations)
        ) {
          for (const ann of (block as { annotations: unknown[] }).annotations) {
            if (
              ann &&
              typeof ann === 'object' &&
              'type' in ann &&
              (ann as { type?: string }).type === 'url_citation' &&
              'url' in ann &&
              typeof (ann as { url?: unknown }).url === 'string'
            ) {
              const rawUrl = (ann as { url: string }).url;
              if (/^https?:\/\//i.test(rawUrl) && !seen.has(rawUrl)) {
                seen.add(rawUrl);
                sources.push({
                  url: rawUrl,
                  title:
                    'title' in ann && typeof (ann as { title?: unknown }).title === 'string'
                      ? (ann as { title: string }).title
                      : undefined,
                });
              }
            }
          }
        }
      }
    }
  }
  return sources;
}

function getSafeThinkingLevel(level: string | undefined): ThinkingLevel | undefined {
  if (!level || !ALLOWED_THINKING_LEVELS.has(level)) return undefined;
  return level as ThinkingLevel;
}

function shortErrorReason(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (/429|RESOURCE_EXHAUSTED|quota|rate limit/i.test(msg)) {
    return 'Rate limit or quota reached';
  }
  if (/401|403|API_KEY_INVALID|PERMISSION_DENIED|invalid.*key/i.test(msg)) {
    return 'Authentication or API key issue';
  }
  if (/abort|timeout/i.test(msg)) {
    return 'Request timed out';
  }
  if (/500|502|503|504|overloaded|unavailable/i.test(msg)) {
    return 'Provider temporarily unavailable';
  }
  return msg.slice(0, 110);
}

type ProviderCandidate = {
  provider: ProviderId;
  model: string;
};

const providerSelectionSchema = z.object({
  provider: z.enum(['gemini', 'openai', 'anthropic', 'groq', 'mistral', 'openrouter']),
  model: z.string().min(1).max(120),
});

function buildProviderChain(
  primaryProvider: ProviderId | undefined,
  primaryModel: string | undefined,
  autoFailover: boolean | undefined,
  fallbackChain: ProviderCandidate[] | undefined
): ProviderCandidate[] {
  const pId: ProviderId = primaryProvider && PROVIDER_MAP.has(primaryProvider) ? primaryProvider : 'gemini';
  const pDef = PROVIDER_MAP.get(pId)!;
  const pModel = primaryModel && primaryModel.trim() ? primaryModel.trim() : pDef.models[0];

  const ordered: ProviderCandidate[] = [{ provider: pId, model: pModel }];
  const seen = new Set<string>([`${pId}:${pModel}`]);

  const pushUnique = (provider: ProviderId, model: string) => {
    const key = `${provider}:${model}`;
    if (!seen.has(key)) {
      seen.add(key);
      ordered.push({ provider, model });
    }
  };

  if (autoFailover === false) {
    return ordered.filter((item) => Boolean(PROVIDER_MAP.get(item.provider)?.getKey()));
  }

  // Always try alternate Gemini model if Gemini key is present (helps recover from per-model 429s)
  if (pId === 'gemini') {
    for (const altModel of PROVIDER_MAP.get('gemini')!.models) {
      pushUnique('gemini', altModel);
    }
  }

  // Append user's configured fallback order
  if (Array.isArray(fallbackChain)) {
    for (const entry of fallbackChain) {
      const def = PROVIDER_MAP.get(entry.provider);
      if (def) {
        pushUnique(entry.provider, entry.model.trim() || def.models[0]);
      }
    }
  }

  // Also append any other configured provider not already queued
  for (const def of PROVIDER_DEFS) {
    if (def.getKey()) {
      pushUnique(def.id, def.models[0]);
    }
  }

  return ordered.filter((item) => Boolean(PROVIDER_MAP.get(item.provider)?.getKey()));
}

type AiCallRequest = {
  systemInstruction: string;
  userPrompt: string;
  thinkingLevel?: ThinkingLevel;
  geminiTools?: Array<{ type: 'url_context' } | { type: 'google_search' }>;
  jsonSchema?: Record<string, unknown>;
  fallbackUserPrompt?: string;
};

type AiCallResponse = {
  text: string;
  sources: Array<{ url: string; title?: string }>;
  groundingUsed: boolean;
};

async function callOpenAiCompatible(
  endpoint: string,
  apiKey: string,
  model: string,
  systemInstruction: string,
  userPrompt: string,
  extraHeaders?: Record<string, string>,
  jsonMode = true
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 35_000);
  try {
    const bodyPayload: Record<string, unknown> = {
      model,
      messages: [
        { role: 'system', content: systemInstruction },
        { role: 'user', content: userPrompt },
      ],
    };
    if (jsonMode) {
      bodyPayload.response_format = { type: 'json_object' };
    }

    const res = await fetch(endpoint, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        ...(extraHeaders || {}),
      },
      body: JSON.stringify(bodyPayload),
    });

    const data = (await res.json().catch(() => ({}))) as {
      choices?: Array<{ message?: { content?: string } }>;
      error?: { message?: string };
    };
    if (!res.ok) {
      throw new Error(data.error?.message || `HTTP ${res.status}`);
    }
    const content = data.choices?.[0]?.message?.content;
    if (!content) {
      throw new Error('Empty response returned by provider.');
    }
    return content;
  } finally {
    clearTimeout(timer);
  }
}

async function callAnthropic(
  apiKey: string,
  model: string,
  systemInstruction: string,
  userPrompt: string
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 35_000);
  try {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model,
        max_tokens: 2048,
        system: systemInstruction,
        messages: [{ role: 'user', content: userPrompt }],
      }),
    });

    const data = (await res.json().catch(() => ({}))) as {
      content?: Array<{ type?: string; text?: string }>;
      error?: { message?: string };
    };
    if (!res.ok) {
      throw new Error(data.error?.message || `HTTP ${res.status}`);
    }
    const text = (data.content || [])
      .filter((c) => c.type === 'text' && typeof c.text === 'string')
      .map((c) => c.text)
      .join('');
    if (!text) {
      throw new Error('Empty response returned by Anthropic.');
    }
    return text;
  } finally {
    clearTimeout(timer);
  }
}

const providerCooldownUntil = new Map<string, number>();

function isTransientAiError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return /429|rate.?limit|quota|resource_exhausted|500|502|503|504|overloaded|timeout|timed out|abort|fetch failed|econnreset|etimedout|empty response|temporar/.test(
    msg
  );
}

function isRateLimitError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return /429|rate.?limit|quota|resource_exhausted|too many requests/.test(msg);
}

function delayMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const safePromise = promise.catch((err) => {
    throw err;
  });
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${Math.round(timeoutMs / 1000)}s.`));
    }, timeoutMs);
  });
  return Promise.race([safePromise, timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

async function invokeSingleProvider(
  candidate: ProviderCandidate,
  req: AiCallRequest
): Promise<AiCallResponse> {
  const def = PROVIDER_MAP.get(candidate.provider);
  if (!def) throw new Error(`Unknown provider: ${candidate.provider}`);
  const apiKey = def.getKey();
  if (!apiKey) throw new Error(`${def.envVar} is not configured.`);

  if (candidate.provider === 'gemini') {
    const safeModel = PROVIDER_MAP.get('gemini')!.models.includes(candidate.model)
      ? candidate.model
      : 'gemini-helium';
    const interactionCall = ai.interactions.create({
      model: safeModel,
      input: req.userPrompt,
      system_instruction: req.systemInstruction,
      ...(req.geminiTools?.length ? { tools: req.geminiTools } : {}),
      ...(req.thinkingLevel ? { generation_config: { thinking_level: req.thinkingLevel } } : {}),
      ...(req.jsonSchema
        ? {
            response_format: {
              type: 'text' as const,
              mime_type: 'application/json' as const,
              schema: req.jsonSchema,
            },
          }
        : {}),
      store: false,
    });
    const interaction = await withTimeout(interactionCall, 25_000, `Gemini (${safeModel})`);
    const text = interaction.output_text || '';
    if (!text.trim()) {
      throw new Error('Empty response returned by Gemini.');
    }
    return {
      text,
      sources: extractUrlCitations(interaction.steps as unknown[] | undefined),
      groundingUsed: Boolean(req.geminiTools?.length),
    };
  }

  const promptForNonGemini = req.fallbackUserPrompt || req.userPrompt;
  const sysForNonGemini = `${req.systemInstruction}\nAlways reply with valid JSON only (no markdown fences or commentary).`;

  if (candidate.provider === 'openai') {
    const text = await callOpenAiCompatible(
      'https://api.openai.com/v1/chat/completions',
      apiKey,
      candidate.model,
      sysForNonGemini,
      promptForNonGemini,
      undefined,
      true
    );
    return { text, sources: [], groundingUsed: false };
  }

  if (candidate.provider === 'groq') {
    const text = await callOpenAiCompatible(
      'https://api.groq.com/openai/v1/chat/completions',
      apiKey,
      candidate.model,
      sysForNonGemini,
      promptForNonGemini,
      undefined,
      true
    );
    return { text, sources: [], groundingUsed: false };
  }

  if (candidate.provider === 'mistral') {
    const text = await callOpenAiCompatible(
      'https://api.mistral.ai/v1/chat/completions',
      apiKey,
      candidate.model,
      sysForNonGemini,
      promptForNonGemini,
      undefined,
      true
    );
    return { text, sources: [], groundingUsed: false };
  }

  if (candidate.provider === 'openrouter') {
    const text = await callOpenAiCompatible(
      'https://openrouter.ai/api/v1/chat/completions',
      apiKey,
      candidate.model,
      sysForNonGemini,
      promptForNonGemini,
      { 'X-Title': 'Sales Agent' },
      false
    );
    return { text, sources: [], groundingUsed: false };
  }

  const text = await callAnthropic(apiKey, candidate.model, sysForNonGemini, promptForNonGemini);
  return { text, sources: [], groundingUsed: false };
}

async function runWithAiFailover(
  candidates: ProviderCandidate[],
  req: AiCallRequest,
  prepareFallbackPrompt?: () => Promise<string>
): Promise<{
  response: AiCallResponse;
  servedBy: {
    provider: ProviderId;
    model: string;
    failovers: Array<{ provider: ProviderId; model: string; reason: string }>;
    groundingUsed: boolean;
  };
}> {
  if (candidates.length === 0) {
    throw new Error(
      'No AI provider keys are configured yet. Add GEMINI_API_KEY, OPENAI_API_KEY, ANTHROPIC_API_KEY, GROQ_API_KEY, MISTRAL_API_KEY, or OPENROUTER_API_KEY in Settings > Secrets.'
    );
  }

  const failovers: Array<{ provider: ProviderId; model: string; reason: string }> = [];
  let cachedFallbackPrompt: string | null = null;
  const now = Date.now();

  // Prioritize healthy candidates not currently in rate-limit cooldown, keeping cooled ones as last resort
  const readyCandidates = candidates.filter((c) => {
    const until = providerCooldownUntil.get(`${c.provider}:${c.model}`) || 0;
    return until <= now;
  });
  const orderedCandidates =
    readyCandidates.length > 0
      ? [
          ...readyCandidates,
          ...candidates.filter((c) => {
            const until = providerCooldownUntil.get(`${c.provider}:${c.model}`) || 0;
            return until > now;
          }),
        ]
      : candidates;

  for (const candidate of orderedCandidates) {
    const candidateKey = `${candidate.provider}:${candidate.model}`;
    const maxAttempts = 2;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        let effectiveReq = req;
        if (candidate.provider !== 'gemini' && prepareFallbackPrompt) {
          if (cachedFallbackPrompt === null) {
            cachedFallbackPrompt = await prepareFallbackPrompt();
          }
          effectiveReq = { ...req, fallbackUserPrompt: cachedFallbackPrompt };
        }

        const response = await invokeSingleProvider(candidate, effectiveReq);
        providerCooldownUntil.delete(candidateKey);
        return {
          response,
          servedBy: {
            provider: candidate.provider,
            model: candidate.model,
            failovers,
            groundingUsed: response.groundingUsed,
          },
        };
      } catch (err) {
        const reason = shortErrorReason(err);
        const transient = isTransientAiError(err);
        if (isRateLimitError(err)) {
          providerCooldownUntil.set(candidateKey, Date.now() + 90_000);
        }
        if (transient && attempt < maxAttempts) {
          const jitter = Math.floor(Math.random() * 250);
          await delayMs(700 * attempt + jitter);
          continue;
        }
        failovers.push({
          provider: candidate.provider,
          model: candidate.model,
          reason,
        });
        break;
      }
    }
  }

  const summary = failovers
    .map((f) => `${PROVIDER_MAP.get(f.provider)?.name || f.provider} (${f.model}): ${f.reason}`)
    .join('; ');
  throw new Error(
    `All configured AI providers hit limits or failed (${summary}). Add another provider key (e.g. OPENAI_API_KEY, ANTHROPIC_API_KEY, GROQ_API_KEY) or check billing in Settings > Secrets.`
  );
}

function getSmtpConfig() {
  const host = cleanSecret(process.env.GMAIL_SMTP_HOST) || 'smtp.gmail.com';
  const port = Number(cleanSecret(process.env.GMAIL_SMTP_PORT) || 465);
  const user = cleanSecret(process.env.GMAIL_SMTP_USER);
  const rawPass = cleanSmtpPassword(process.env.GMAIL_SMTP_APP_PASSWORD);
  const pass = isPlaceholderSecret(rawPass) ? '' : rawPass;
  return {
    configured: Boolean(user && pass),
    host,
    port: Number.isFinite(port) && port > 0 && port < 65536 ? port : 465,
    user,
    pass,
  };
}

function getWhatsAppConfig() {
  const cleanedToken = cleanBearerToken(process.env.WHATSAPP_ACCESS_TOKEN);
  const token = isPlaceholderSecret(cleanedToken) ? '' : cleanedToken;
  const phoneNumberId = cleanSecret(process.env.WHATSAPP_PHONE_NUMBER_ID).replace(/[^\d]/g, '');
  const businessAccountId = cleanSecret(process.env.WHATSAPP_BUSINESS_ACCOUNT_ID).replace(/[^\d]/g, '');
  const tokenFormatIssue =
    Boolean(token) && (token.length < 40 || !/^[A-Za-z0-9._-]+$/.test(token));
  return {
    configured: Boolean(token && phoneNumberId && /^\d+$/.test(phoneNumberId)),
    token,
    tokenFormatIssue,
    phoneNumberId,
    businessAccountId,
  };
}

function getWebhookSigningSecret(): string {
  return getUsableSecret(process.env.CRM_WEBHOOK_SECRET);
}

function formatMetaTokenError(message: string | undefined, fallback: string): string {
  const msg = message || fallback;
  if (/cannot parse access token|invalid oauth access token|malformed access token/i.test(msg)) {
    return `${msg}. Update WHATSAPP_ACCESS_TOKEN in AI Studio Settings (gear icon, top-right) > Secrets using a valid Meta Graph API or System User token (usually starts with EAA, without quotes or "Bearer ").`;
  }
  return msg;
}

const app = express();
const defaultJsonParser = express.json({ limit: '2mb' });
const uploadJsonParser = express.json({ limit: '8mb' });
const allowedOrigins = new Set(
  [
    'http://localhost:3000',
    'http://127.0.0.1:3000',
    cleanSecret(process.env.APP_URL).replace(/\/+$/, ''),
    ...(cleanSecret(process.env.ALLOWED_ORIGINS)
      ? cleanSecret(process.env.ALLOWED_ORIGINS)
          .split(',')
          .map((o) => o.trim().replace(/\/+$/, ''))
          .filter(Boolean)
      : []),
  ].filter(Boolean)
);

app.use((req, res, next) => {
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin.replace(/\/+$/, '') : '';
  if (origin && allowedOrigins.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Google-Access-Token');
  }
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  if (req.path === '/api/files/upload') {
    uploadJsonParser(req, res, next);
  } else {
    defaultJsonParser(req, res, next);
  }
});

// Public health endpoint
app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

// Exchange a verified Google OAuth access token for a server-signed 10-hour app session token
app.post('/api/auth/session', async (req, res) => {
  const googleToken = getBearerToken(req) || getGoogleAccessTokenHeader(req);
  if (!googleToken || googleToken.startsWith(APP_SESSION_PREFIX)) {
    res.status(401).json({ error: 'A valid Google sign-in token is required.' });
    return;
  }
  const verified = await verifyGoogleBearerToken(googleToken);
  if (!verified.ok) {
    res.status(verified.status).json({ error: verified.error });
    return;
  }
  const minted = mintAppSessionToken(verified.user);
  res.json({
    appToken: minted.appToken,
    user: verified.user,
    sessionTtlSeconds: Math.floor(APP_SESSION_TTL_MS / 1000),
    issuedAt: minted.issuedAt,
    expiresAt: minted.expiresAt,
  });
});

// Authenticated session memory metadata (never returns raw token)
app.get('/api/auth/session', requireGoogleAuth, (req: AuthenticatedRequest, res) => {
  pruneTokenCache();
  const key = req.accessToken ? hashToken(req.accessToken) : '';
  const entry = key ? tokenCache.get(key) : undefined;
  res.json({
    email: req.authUser?.email || '',
    name: req.authUser?.name || '',
    cacheTtlSeconds: Math.floor(TOKEN_CACHE_TTL_MS / 1000),
    verifiedAt: entry ? new Date(entry.cachedAt).toISOString() : null,
    cacheExpiresAt: entry ? new Date(entry.expiresAt).toISOString() : null,
    sessionType: req.appSession ? 'app-10h' : 'google-1h',
    sessionTtlSeconds: req.appSession
      ? Math.floor(APP_SESSION_TTL_MS / 1000)
      : Math.floor(TOKEN_CACHE_TTL_MS / 1000),
    sessionExpiresAt: req.appSession ? new Date(req.appSession.exp).toISOString() : null,
    googleTokenConnected: Boolean(req.accessToken),
  });
});

// Immediately revoke app session and evict hashed Google token from server memory on sign-out / refresh
app.post('/api/auth/logout', requireGoogleAuth, (req: AuthenticatedRequest, res) => {
  if (req.appSession) {
    revokedSessionIds.set(req.appSession.jti, req.appSession.exp);
  }
  if (req.accessToken) {
    tokenCache.delete(hashToken(req.accessToken));
  }
  res.json({ ok: true });
});

// Integration readiness flags (authenticated, booleans only — never returns secret values)
app.get('/api/integrations/status', requireGoogleAuth, (_req, res) => {
  const smtp = getSmtpConfig();
  const wa = getWhatsAppConfig();
  res.json({
    gemini: {
      configured: Boolean(PROVIDER_MAP.get('gemini')?.getKey()),
      models: PROVIDER_MAP.get('gemini')!.models,
    },
    providers: PROVIDER_DEFS.map((def) => ({
      id: def.id,
      name: def.name,
      envVar: def.envVar,
      configured: Boolean(def.getKey()),
      models: def.models,
      supportsLiveSearch: def.supportsLiveSearch,
    })),
    smtp: {
      configured: smtp.configured,
      passwordConfigured: Boolean(smtp.pass),
      host: smtp.host,
      port: smtp.port,
      senderConfigured: Boolean(smtp.user),
      senderHint: smtp.user ? smtp.user.replace(/(^.).*(@.*$)/, '$1***$2') : null,
    },
    whatsapp: {
      configured: wa.configured,
      tokenConfigured: Boolean(wa.token),
      tokenFormatIssue: wa.tokenFormatIssue,
      phoneNumberIdHint: wa.phoneNumberId ? `•••${wa.phoneNumberId.slice(-4)}` : null,
    },
    webhookSigningConfigured: Boolean(getWebhookSigningSecret()),
  });
});

// Shared AI routing schema on client requests
const aiRoutingFields = {
  provider: z.enum(['gemini', 'openai', 'anthropic', 'groq', 'mistral', 'openrouter']).optional(),
  model: z.string().max(120).optional(),
  autoFailover: z.boolean().optional(),
  fallbackChain: z.array(providerSelectionSchema).max(6).optional(),
  thinkingLevel: z.string().optional(),
};

// Step 2: Analyze business website URL with automatic multi-AI failover
const analyzeSchema = z.object({
  url: z.string().min(3).max(500),
  businessNotes: z.string().max(1500).optional(),
  tone: z.string().max(80).optional(),
  ctaGoal: z.string().max(160).optional(),
  ...aiRoutingFields,
});

app.post('/api/agent/analyze-website', requireGoogleAuth, async (req, res) => {
  const parsed = analyzeSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please provide a valid website URL and optional notes.' });
    return;
  }

  const urlCheck = await validatePublicUrl(parsed.data.url, false);
  if (!urlCheck.ok) {
    res.status(400).json({ error: urlCheck.error });
    return;
  }

  const thinkingLevel = getSafeThinkingLevel(parsed.data.thinkingLevel) ?? 'medium';
  const tone = parsed.data.tone?.trim() || 'Consultative and concise';
  const ctaGoal = parsed.data.ctaGoal?.trim() || 'Book a 15-minute discovery call';
  const notes = parsed.data.businessNotes?.trim() || '';

  const buildBaseInstructions = (websiteContextBlock: string) =>
    [
      websiteContextBlock,
      notes ? `Additional context from the business owner: ${notes}` : '',
      `Sales agent tone: ${tone}. Primary conversion goal: ${ctaGoal}.`,
      'Return ONLY a single valid JSON object (no markdown commentary) with these exact keys:',
      '{',
      '  "companyName": "string",',
      '  "tagline": "string (1 short sentence)",',
      '  "summary": "string (2-3 sentences explaining what the business does and who it serves)",',
      '  "industry": "string",',
      '  "services": ["string (3 to 6 core services or products)"],',
      '  "targetAudience": ["string (3 to 5 ideal customer segments/roles)"],',
      '  "painPoints": ["string (3 to 5 problems the business solves)"],',
      '  "valuePropositions": ["string (3 to 5 differentiators or outcomes)"],',
      '  "pricingModel": "string (observed pricing tier/model or custom quote)",',
      '  "suggestedLeadQueries": ["string (3 specific Google Search queries to find LOCAL SMALL & MEDIUM businesses like small enterprises, small showrooms, schools, tutorials/tuition centers, clinics, salons, boutiques, bakeries, interior designers, coaching institutes, gyms, restaurants, real estate agents — NEVER IT companies, SaaS platforms, or big brands)"],',
      '  "discoveryQuestions": ["string (4 concise qualification questions for a discovery call)"],',
      '  "objectionHandlers": [{"objection": "string", "response": "string"} (3 entries)],',
      '  "emailTemplate": {"subject": "string", "body": "string (under 130 words using {{contactName}} and {{companyName}} placeholders)"},',
      '  "whatsappTemplate": "string (under 65 words, warm & direct, using {{contactName}} and {{companyName}} placeholders)",',
      '  "systemPrompt": "string (complete sales agent persona & guardrails prompt, 120-200 words)"',
      '}',
    ]
      .filter(Boolean)
      .join('\n');

  const candidates = buildProviderChain(
    parsed.data.provider,
    parsed.data.model,
    parsed.data.autoFailover,
    parsed.data.fallbackChain
  );

  try {
    const { response, servedBy } = await runWithAiFailover(
      candidates,
      {
        systemInstruction:
          'You are a senior B2B sales strategist. Analyze the provided business accurately. Never fabricate pricing or claims not supported by the site or notes. Output strict valid JSON matching the requested schema.',
        userPrompt: buildBaseInstructions(`Analyze this business website thoroughly: ${urlCheck.url}`),
        thinkingLevel,
        geminiTools: [{ type: 'url_context' }, { type: 'google_search' }],
      },
      async () => {
        try {
          const pageText = await fetchPublicPageText(urlCheck.url);
          return buildBaseInstructions(
            `Analyze this business website (${urlCheck.url}). Extracted public website text:\n"""\n${pageText}\n"""`
          );
        } catch {
          return buildBaseInstructions(
            `Analyze the business at website URL ${urlCheck.url} using the owner's positioning notes below (direct webpage fetch was unavailable).`
          );
        }
      }
    );

    const data = extractJsonObject<Record<string, unknown>>(response.text);
    if (!data || typeof data.companyName !== 'string') {
      res.status(502).json({
        error:
          'Could not parse a structured business profile from that website. Try adding brief positioning notes and analyzing again.',
      });
      return;
    }

    res.json({
      profile: {
        ...data,
        websiteUrl: urlCheck.url,
        analyzedAt: new Date().toISOString(),
        sources: response.sources,
        servedBy,
      },
    });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Website analysis failed.',
    });
  }
});

// Lead Generation with automatic multi-AI failover
const leadSearchSchema = z.object({
  query: z.string().min(2).max(240),
  region: z.string().max(120).optional(),
  count: z.number().int().min(3).max(12).optional(),
  businessSummary: z.string().max(1000).optional(),
  services: z.array(z.string().max(120)).max(8).optional(),
  ...aiRoutingFields,
});

const EXCLUDED_BIG_DOMAINS = [
  'freshworks.com', 'quikr.com', 'instamojo.com', 'shopmatic.com', 'zoho.com', 'shopify.com',
  'amazon.', 'flipkart.com', 'myntra.com', 'meesho.com', 'indiamart.com', 'justdial.com',
  'sulekha.com', 'razorpay.com', 'paytm.com', 'phonepe.com', 'swiggy.com', 'zomato.com',
  'olx.', 'makemytrip.com', 'urbancompany.com', 'byjus.com', 'infosys.com', 'tcs.com',
  'wipro.com', 'hcltech.com', 'accenture.com', 'cognizant.com', 'techmahindra.com',
  'zimplistic.com', 'microsoft.com', 'google.com', 'meta.com', 'facebook.com', 'linkedin.com',
  'salesforce.com', 'hubspot.com', 'wix.com', 'wordpress.com', 'squarespace.com', 'godaddy.com',
  'canva.com', 'adobe.com', 'mailchimp.com', 'stripe.com', 'paypal.com', 'bigcommerce.com',
  'dukaan.io', 'mydukaan.io', 'bikayi.com', 'cashfree.com', 'juspay.in', 'clevertap.com',
  'moengage.com', 'postman.com', 'browserstack.com', 'chargebee.com', 'leadsquared.com',
  'zerodha.com', 'groww.in', 'cred.club', 'nykaa.com', 'bigbasket.com', 'blinkit.com',
  'practo.com', '1mg.com', 'pharmeasy.in', 'cars24.com', 'spinny.com', 'cardekho.com',
  'magicbricks.com', '99acres.com', 'housing.com', 'nobroker.in', 'yatra.com', 'redbus.in',
  'bookmyshow.com', 'naukri.com', 'glassdoor.', 'indeed.com', 'coursera.org', 'udemy.com',
  'unacademy.com', 'upgrad.com', 'scaler.com', 'capgemini.com', 'deloitte.com', 'ibm.com',
  'oracle.com', 'sap.com', 'cisco.com', 'intel.com', 'nvidia.com', 'atlassian.com',
  'github.com', 'gitlab.com', 'notion.so', 'slack.com', 'zoom.us', 'dropbox.com', 'oyorooms.com',
];

const EXCLUDED_BIG_BRAND_RE =
  /\b(freshworks|quikr|instamojo|shopmatic|zoho|shopify|amazon|flipkart|myntra|meesho|indiamart|justdial|sulekha|razorpay|paytm|phonepe|swiggy|zomato|olx|makemytrip|urban company|byju'?s|infosys|tcs|tata consultancy|wipro|hcltech|accenture|cognizant|tech mahindra|zimplistic|microsoft|salesforce|hubspot|dukaan|cashfree|juspay|clevertap|moengage|postman|browserstack|chargebee|leadsquared|zerodha|groww|nykaa|bigbasket|blinkit|practo|pharmeasy|magicbricks|99acres|nobroker|bookmyshow|naukri|unacademy|upgrad|capgemini|deloitte|oracle|atlassian)\b/i;

const EXCLUDED_IT_SAAS_RE =
  /\b(saas|software|it services|it consulting|it company|information technology|web development|app development|software development|mobile app agency|digital agency|digital marketing agency|developer tools|devtools|cloud platform|payment gateway|fintech platform|marketplace|classifieds|crm platform|erp software|ai platform|edtech platform|hosting provider|cybersecurity|ecommerce platform|e-commerce platform|store builder|website builder)\b/i;

function isExcludedBigOrTechLead(
  lead: { companyName: string; website?: string; industry?: string; fitReason?: string },
  query: string
): boolean {
  const queryWantsTech = /\b(saas|software|it compan|tech startup|app dev|web dev|developer tool|fintech|agency)\b/i.test(query);
  const nameLower = (lead.companyName || '').toLowerCase();
  const host = (() => {
    try {
      return lead.website ? new URL(lead.website).hostname.toLowerCase() : '';
    } catch {
      return (lead.website || '').toLowerCase();
    }
  })();

  if (EXCLUDED_BIG_DOMAINS.some((d) => host.includes(d))) return true;
  if (EXCLUDED_BIG_BRAND_RE.test(nameLower)) return true;
  if (!queryWantsTech) {
    if (EXCLUDED_IT_SAAS_RE.test(`${lead.industry || ''} ${lead.companyName || ''}`)) return true;
  }
  return false;
}

app.post('/api/leads/search', requireGoogleAuth, async (req, res) => {
  const parsed = leadSearchSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please enter a valid lead search query.' });
    return;
  }

  const thinkingLevel = getSafeThinkingLevel(parsed.data.thinkingLevel) ?? 'low';
  const count = parsed.data.count ?? 6;
  const regionText = parsed.data.region?.trim() ? ` in ${parsed.data.region.trim()}` : '';
  const queryText = parsed.data.query.trim();

  const prompt = [
    `Find ${count} real, LOCAL SMALL-SCALE / SMB businesses (1 to 50 employees, independent or regional companies) matching: "${queryText}"${regionText}.`,
    parsed.data.businessSummary
      ? `Our startup agency context (for fit rationale only — do NOT return competitors): ${parsed.data.businessSummary}`
      : '',
    parsed.data.services?.length
      ? `Our service categories (pick the single best matching one for "recommendedService"): ${parsed.data.services.join(', ')}`
      : '',
    'STRICT SMALL-BUSINESS TARGETING RULES:',
    '- Target ONLY real small & medium local businesses that actually NEED website development or digital marketing (e.g. small enterprises, small showrooms, schools, tutorials & tuition centers, coaching institutes, clinics, dentists, bakeries, restaurants, boutiques, salons, gyms, interior designers, furniture/hardware/auto showrooms, local real estate brokers, event planners, wedding photographers, workshops, regional manufacturers/distributors, local travel operators).',
    '- NEVER return big brands, unicorns, public enterprises, marketplaces, listing directories, IT/software companies, SaaS platforms, payment gateways, developer tools, website builders, or competing digital marketing agencies.',
    '- Specifically EXCLUDE platforms like Freshworks, Quikr, Instamojo, Shopmatic, Zoho, Shopify, Razorpay, Paytm, IndiaMART, Justdial, Sulekha, Amazon, Flipkart, Meesho, Infosys, TCS, Wipro, Swiggy, Zomato, Practo, etc.',
    '- Include official company websites (if they have one), ALL publicly listed business contact details (phone, WhatsApp, email), and social URLs. Do NOT invent emails, phone numbers, WhatsApp numbers, or social URLs — leave unverified fields as "".',
    '- If a business has NO website AND NO contact details (no email, no phone, no WhatsApp), omit it entirely.',
    '- If a business has NO website but HAS phone/WhatsApp/email, include it and set "recommendedService" to "Website Development".',
    '- For sales-related businesses WITH a website, prioritize "Digital Marketing" (or matching SEO/ads/growth service from our list).',
    'Return ONLY a valid JSON object (no markdown commentary) with this exact shape:',
    '{',
    '  "leads": [',
    '    {',
    '      "companyName": "string",',
    '      "website": "string (full https:// URL if known)",',
    '      "industry": "string",',
    '      "location": "string",',
    '      "address": "string (public HQ or office address if listed, otherwise empty string)",',
    '      "contactName": "string (public founder/exec name if known, otherwise empty string)",',
    '      "contactRole": "string (role/title like Founder or Marketing Director if known)",',
    '      "contactEmail": "string (primary public email ONLY if listed, otherwise empty string)",',
    '      "secondaryEmails": ["string (any other publicly listed contact/sales emails)"],',
    '      "phone": "string (public phone number ONLY if listed, otherwise empty string)",',
    '      "whatsappNumber": "string (public WhatsApp number in E.164 format if listed, otherwise empty string)",',
    '      "socials": {',
    '        "linkedin": "string (full https:// URL if publicly listed)",',
    '        "instagram": "string (full https:// URL if publicly listed)",',
    '        "facebook": "string (full https:// URL if publicly listed)",',
    '        "x": "string (full https:// URL if publicly listed)",',
    '        "youtube": "string (full https:// URL if publicly listed)",',
    '        "github": "string (full https:// URL if publicly listed)"',
    '      },',
    '      "recommendedService": "string (service category we should pitch)",',
    '      "serviceCategoryReason": "string (1 short sentence why this service fits)",',
    '      "fitReason": "string (1 concise sentence explaining why this small business fits)"',
    '    }',
    '  ]',
    '}',
  ]
    .filter(Boolean)
    .join('\n');

  const candidates = buildProviderChain(
    parsed.data.provider,
    parsed.data.model,
    parsed.data.autoFailover,
    parsed.data.fallbackChain
  );

  try {
    const { response, servedBy } = await runWithAiFailover(candidates, {
      systemInstruction:
        'You are a local SMB lead researcher helping a startup web & digital marketing agency find small and medium-scale business clients (small enterprises, small showrooms, schools, tutorials, tuition centers, coaching institutes, shops, clinics, salons, restaurants, boutiques, interior studios, gyms, dealers, real estate brokers). NEVER return big brands, marketplaces, directories, SaaS/software products, IT companies, or competing agencies. Only return real, smaller local businesses with publicly listed contact details. Never fabricate emails, phone numbers, or URLs. Output strict JSON.',
      userPrompt: prompt,
      thinkingLevel,
      geminiTools: [{ type: 'google_search' }],
    });

    const data = extractJsonObject<{ leads?: unknown[] }>(response.text);
    const rawLeads = Array.isArray(data?.leads) ? data.leads : [];
    const nowIso = new Date().toISOString();

    const mappedLeads = rawLeads
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
      .map((item) => {
        const rawSocials =
          item.socials && typeof item.socials === 'object'
            ? (item.socials as Record<string, unknown>)
            : {};
        const socials = {
          linkedin: safeHttpUrl(rawSocials.linkedin) || undefined,
          instagram: safeHttpUrl(rawSocials.instagram) || undefined,
          facebook: safeHttpUrl(rawSocials.facebook) || undefined,
          x: safeHttpUrl(rawSocials.x) || undefined,
          youtube: safeHttpUrl(rawSocials.youtube) || undefined,
          github: safeHttpUrl(rawSocials.github) || undefined,
        };
        const secondaryEmails = Array.isArray(item.secondaryEmails)
          ? item.secondaryEmails
              .filter((e): e is string => typeof e === 'string')
              .map((e) => e.trim())
              .filter((e) => isLikelyRealEmail(e))
              .slice(0, 5)
          : [];
        return {
          id: crypto.randomUUID(),
          companyName: String(item.companyName || '').trim().slice(0, 120),
          website: safeHttpUrl(item.website),
          industry: String(item.industry || '').trim().slice(0, 80),
          location: String(item.location || '').trim().slice(0, 100),
          address: String(item.address || '').trim().slice(0, 220),
          contactName: String(item.contactName || '').trim().slice(0, 80),
          contactRole: String(item.contactRole || '').trim().slice(0, 80),
          contactEmail: String(item.contactEmail || '').trim().slice(0, 120),
          secondaryEmails,
          phone: String(item.phone || '').trim().slice(0, 40),
          whatsappNumber: String(item.whatsappNumber || '').trim().slice(0, 40),
          socials,
          recommendedService: String(item.recommendedService || '').trim().slice(0, 120),
          serviceCategoryReason: String(item.serviceCategoryReason || '').trim().slice(0, 260),
          fitReason: String(item.fitReason || '').trim().slice(0, 260),
          status: 'new' as const,
          discoveredAt: nowIso,
          websiteCheckedAt: undefined as string | undefined,
          auditWeaknesses: [] as string[],
          auditSummary: '',
        };
      })
      .filter((lead) => lead.companyName.length > 0);

    // Block big brands, marketplaces, directories, SaaS platforms & IT/dev companies before website audit
    let filteredBigOrTechCount = 0;
    const smbCandidates = mappedLeads.filter((lead) => {
      if (isExcludedBigOrTechLead(lead, queryText)) {
        filteredBigOrTechCount += 1;
        return false;
      }
      return true;
    });

    // Enrich & run digital weakness audit for leads with a website (bounded concurrency)
    let enrichedCount = 0;
    const ENRICH_BATCH = 3;
    for (let i = 0; i < smbCandidates.length; i += ENRICH_BATCH) {
      const slice = smbCandidates.slice(i, i + ENRICH_BATCH);
      await Promise.all(
        slice.map(async (lead) => {
          if (!lead.website) {
            lead.auditWeaknesses = [
              'No website listed — losing Google Search visibility and online customer inquiries.',
            ];
            lead.auditSummary = 'Strong candidate for Website Development outreach.';
            return;
          }
          try {
            const extracted = await extractContactsFromWebsite(lead.website);
            const merged = mergeExtractedContactsIntoLead(lead, extracted);
            lead.contactEmail = merged.lead.contactEmail;
            lead.secondaryEmails = merged.lead.secondaryEmails;
            lead.phone = merged.lead.phone;
            lead.whatsappNumber = merged.lead.whatsappNumber;
            lead.socials = merged.lead.socials;
            lead.auditWeaknesses = extracted.auditWeaknesses || [];
            lead.auditSummary = extracted.auditSummary || '';
            lead.websiteCheckedAt = new Date().toISOString();
            if (merged.foundCount > 0) enrichedCount += 1;
          } catch {
            lead.websiteCheckedAt = new Date().toISOString();
          }
        })
      );
    }

    // Apply validity gate + Website Development pitch + sales-focused Digital Marketing prioritization
    let filteredInvalidCount = 0;
    const leads = [];
    for (const lead of smbCandidates) {
      const cls = classifyServerLead(lead, parsed.data.services);
      if (cls.isInvalid) {
        filteredInvalidCount += 1;
        continue;
      }
      let recommendedService = cls.recommendedService;
      let serviceCategoryReason = cls.serviceCategoryReason;
      if (
        !cls.needsWebsite &&
        /\b(retail|shop|store|showroom|sales|ecommerce|e-commerce|dealer|distributor|enterprise|school|tutorial|tuition|academy|institute|clinic|salon|restaurant|cafe|bakery|hotel|real estate|property|interior|wedding|event|photography|travel|education|coaching|fitness|gym)\b/i.test(
          `${lead.industry} ${lead.companyName} ${lead.fitReason}`
        )
      ) {
        const dmMatch = (parsed.data.services || []).find((svc) =>
          /\b(digital marketing|seo|ads|social media|performance marketing|lead generation)\b/i.test(svc)
        );
        if (dmMatch) {
          recommendedService = dmMatch.trim();
          serviceCategoryReason = `Sales-driven ${lead.industry || 'business'} with an existing site — prioritize ${dmMatch.trim()} to increase leads and conversions.`;
        }
      }
      leads.push({
        ...lead,
        enrichmentStatus: cls.enrichmentStatus,
        needsWebsite: cls.needsWebsite,
        recommendedService,
        serviceCategoryReason,
        fitReason:
          lead.fitReason ||
          (cls.needsWebsite
            ? 'No website found — strong candidate for Website Development outreach.'
            : serviceCategoryReason),
      });
    }

    res.json({
      leads,
      sources: response.sources,
      servedBy,
      filteredInvalidCount,
      filteredBigOrTechCount,
      enrichedCount,
    });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Lead search failed.',
    });
  }
});

// Enrich an existing lead's missing contacts & social links from its public website
const enrichLeadSchema = z.object({
  website: z.string().min(4).max(300),
  services: z.array(z.string().max(120)).max(12).optional(),
  lead: z.object({
    companyName: z.string().max(120).optional(),
    contactEmail: z.string().max(120).optional(),
    secondaryEmails: z.array(z.string().max(120)).max(8).optional(),
    phone: z.string().max(40).optional(),
    whatsappNumber: z.string().max(40).optional(),
    fitReason: z.string().max(300).optional(),
    recommendedService: z.string().max(120).optional(),
    serviceCategoryReason: z.string().max(300).optional(),
    socials: z
      .object({
        linkedin: z.string().max(300).optional(),
        instagram: z.string().max(300).optional(),
        facebook: z.string().max(300).optional(),
        x: z.string().max(300).optional(),
        youtube: z.string().max(300).optional(),
        github: z.string().max(300).optional(),
      })
      .optional(),
  }),
});

app.post('/api/leads/enrich', requireGoogleAuth, async (req, res) => {
  const parsed = enrichLeadSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please provide a valid website URL to enrich.' });
    return;
  }

  const normalizedWebsite = /^https?:\/\//i.test(parsed.data.website.trim())
    ? parsed.data.website.trim()
    : `https://${parsed.data.website.trim()}`;
  const urlCheck = await validatePublicUrl(normalizedWebsite, true);
  if (!urlCheck.ok) {
    res.status(400).json({ error: urlCheck.error });
    return;
  }

  try {
    const extracted = await extractContactsFromWebsite(urlCheck.url);
    const current = {
      website: urlCheck.url,
      contactEmail: (parsed.data.lead.contactEmail || '').trim(),
      secondaryEmails: Array.isArray(parsed.data.lead.secondaryEmails)
        ? parsed.data.lead.secondaryEmails
        : [],
      phone: (parsed.data.lead.phone || '').trim(),
      whatsappNumber: (parsed.data.lead.whatsappNumber || '').trim(),
      fitReason: (parsed.data.lead.fitReason || '').trim(),
      recommendedService: (parsed.data.lead.recommendedService || '').trim(),
      serviceCategoryReason: (parsed.data.lead.serviceCategoryReason || '').trim(),
      socials: {
        linkedin: safeHttpUrl(parsed.data.lead.socials?.linkedin) || undefined,
        instagram: safeHttpUrl(parsed.data.lead.socials?.instagram) || undefined,
        facebook: safeHttpUrl(parsed.data.lead.socials?.facebook) || undefined,
        x: safeHttpUrl(parsed.data.lead.socials?.x) || undefined,
        youtube: safeHttpUrl(parsed.data.lead.socials?.youtube) || undefined,
        github: safeHttpUrl(parsed.data.lead.socials?.github) || undefined,
      },
    };

    const merged = mergeExtractedContactsIntoLead(current, extracted);
    const cls = classifyServerLead(merged.lead, parsed.data.services);
    res.json({
      enriched: {
        ...merged.lead,
        enrichmentStatus: cls.enrichmentStatus,
        needsWebsite: cls.needsWebsite,
        recommendedService: cls.recommendedService,
        serviceCategoryReason: cls.serviceCategoryReason,
        auditWeaknesses: extracted.auditWeaknesses || [],
        auditSummary: extracted.auditSummary || '',
        websiteCheckedAt: new Date().toISOString(),
      },
      foundCount: merged.foundCount,
      checkedPages: extracted.checkedPages,
    });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Website contact enrichment failed.',
    });
  }
});

// Draft personalized outreach with automatic multi-AI failover
const draftSchema = z.object({
  channel: z.enum(['email', 'whatsapp']),
  followUpStep: z.number().int().min(1).max(5).optional(),
  tone: z.string().max(100).optional(),
  ctaGoal: z.string().max(160).optional(),
  includeUnsubscribe: z.boolean().optional(),
  companyName: z.string().max(120),
  businessSummary: z.string().max(1200),
  systemPrompt: z.string().max(2000).optional(),
  lead: z.object({
    companyName: z.string().max(120),
    website: z.string().max(300).optional(),
    industry: z.string().max(80).optional(),
    contactName: z.string().max(80).optional(),
    fitReason: z.string().max(300).optional(),
    recommendedService: z.string().max(120).optional(),
    needsWebsite: z.boolean().optional(),
  }),
  meetingLink: z.string().max(300).optional(),
  ...aiRoutingFields,
});

app.post('/api/outreach/draft', requireGoogleAuth, async (req, res) => {
  const parsed = draftSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid outreach draft request.' });
    return;
  }

  const {
    channel,
    followUpStep = 1,
    tone = 'Consultative and concise',
    ctaGoal = 'Book a 15-minute discovery call',
    includeUnsubscribe = true,
    companyName,
    businessSummary,
    systemPrompt,
    lead,
    meetingLink,
  } = parsed.data;

  const thinkingLevel = getSafeThinkingLevel(parsed.data.thinkingLevel) ?? 'low';

  const userPrompt = [
    `Draft a ${channel === 'email' ? 'cold sales email' : 'WhatsApp business message'} (touchpoint #${followUpStep}).`,
    `Sender business: ${companyName}. Summary: ${businessSummary}.`,
    `Target prospect company: ${lead.companyName}${lead.industry ? ` (${lead.industry})` : ''}.`,
    lead.contactName ? `Prospect contact name: ${lead.contactName}` : 'No named contact yet; address appropriately.',
    lead.fitReason ? `Why they are a good fit: ${lead.fitReason}` : '',
    lead.needsWebsite
      ? 'PITCH FOCUS: This prospect has NO website listed yet but has public contact details. Pitch Website Development — building a modern, mobile-friendly website that captures leads and builds credibility online.'
      : lead.recommendedService
      ? `SERVICE CATEGORY TO PITCH: ${lead.recommendedService}. Tailor the value proposition specifically to this service.`
      : '',
    `Tone: ${tone}. Call to action: ${ctaGoal}.`,
    meetingLink ? `Optional Google Meet link to reference: ${meetingLink}` : '',
    channel === 'email'
      ? `Keep the email crisp (under 130 words), plain text, personalized, zero hype or exclamation spam.${includeUnsubscribe ? ' End with a polite one-line opt-out sentence.' : ''}`
      : 'Keep the WhatsApp message conversational and brief (under 65 words), no subject line, zero spammy formatting.',
    'Return ONLY a JSON object: {"subject": "string (empty string for WhatsApp)", "body": "string"}.',
  ]
    .filter(Boolean)
    .join('\n');

  const candidates = buildProviderChain(
    parsed.data.provider,
    parsed.data.model,
    parsed.data.autoFailover,
    parsed.data.fallbackChain
  );

  try {
    const { response, servedBy } = await runWithAiFailover(candidates, {
      systemInstruction:
        systemPrompt ||
        'You write concise, respectful, high-converting B2B sales outreach messages tailored to the recipient.',
      userPrompt,
      thinkingLevel,
      jsonSchema: {
        type: 'object',
        properties: {
          subject: { type: 'string', description: 'Short natural email subject line (empty string for WhatsApp).' },
          body: { type: 'string', description: 'Plain text message body.' },
        },
        required: ['subject', 'body'],
      },
    });

    const result = extractJsonObject<{ subject?: string; body?: string }>(response.text);
    if (!result?.body) {
      res.status(502).json({ error: 'Failed to generate message draft. Please try again.' });
      return;
    }

    res.json({
      subject: channel === 'email' ? result.subject || `Quick note for ${lead.companyName}` : '',
      body: result.body,
      servedBy,
    });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Draft generation failed.',
    });
  }
});

// Autonomous Agent: generate a unique multi-channel campaign or follow-up message for a lead
const uniqueCampaignSchema = z.object({
  mode: z.enum(['campaign', 'followup']).default('campaign'),
  followUpStep: z.number().int().min(1).max(10).optional(),
  companyName: z.string().min(1).max(120),
  businessSummary: z.string().min(1).max(1200),
  systemPrompt: z.string().max(4000).optional(),
  tone: z.string().max(120).optional(),
  ctaGoal: z.string().max(160).optional(),
  includeUnsubscribe: z.boolean().optional(),
  meetingLink: z.string().max(300).optional(),
  previousTouchSummary: z.string().max(600).optional(),
  lead: z.object({
    companyName: z.string().min(1).max(120),
    website: z.string().max(300).optional(),
    industry: z.string().max(80).optional(),
    location: z.string().max(120).optional(),
    contactName: z.string().max(80).optional(),
    fitReason: z.string().max(300).optional(),
    recommendedService: z.string().max(120).optional(),
    needsWebsite: z.boolean().optional(),
    auditWeaknesses: z.array(z.string().max(260)).max(6).optional(),
  }),
  ...aiRoutingFields,
});

app.post('/api/agent/unique-campaign', requireGoogleAuth, async (req, res) => {
  const parsed = uniqueCampaignSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid campaign generation request.' });
    return;
  }

  const {
    mode,
    followUpStep = mode === 'followup' ? 2 : 1,
    companyName,
    businessSummary,
    systemPrompt,
    tone = 'Consultative and concise',
    ctaGoal = 'Book a 15-minute Google Meet discovery call',
    includeUnsubscribe = true,
    meetingLink,
    previousTouchSummary,
    lead,
  } = parsed.data;

  const thinkingLevel = getSafeThinkingLevel(parsed.data.thinkingLevel) ?? 'low';

  const userPrompt = [
    mode === 'campaign'
      ? `Create a unique first-touch B2B campaign angle for ${lead.companyName}.`
      : `Create follow-up touchpoint #${followUpStep} for ${lead.companyName} across email and WhatsApp to gently guide them to a Google Meet call.`,
    `Sender business: ${companyName}. Summary: ${businessSummary}.`,
    `Prospect: ${lead.companyName}${lead.industry ? ` (${lead.industry})` : ''}${lead.location ? ` in ${lead.location}` : ''}.`,
    lead.contactName ? `Contact: ${lead.contactName}.` : '',
    lead.fitReason ? `Fit insight: ${lead.fitReason}.` : '',
    lead.needsWebsite
      ? 'PITCH FOCUS: This prospect currently has NO website listed, only contact details. Pitch Website Development — clearly mention that without a website they miss Google Search customers and online trust, and offer to build a fast conversion-ready website.'
      : lead.recommendedService
      ? `SERVICE CATEGORY TO PITCH: ${lead.recommendedService}. Focus both email and WhatsApp messages on this service.`
      : '',
    Array.isArray(lead.auditWeaknesses) && lead.auditWeaknesses.length > 0
      ? `SPECIFIC WEAKNESSES FOUND (respectfully mention 1-2 gaps and explain we can fix them):\n- ${lead.auditWeaknesses.slice(0, 3).join('\n- ')}`
      : '',
    previousTouchSummary ? `Previous outreach summary: ${previousTouchSummary}.` : '',
    meetingLink ? `Google Meet booking / room link: ${meetingLink}` : '',
    `Tone: ${tone}. Primary CTA: ${ctaGoal}.`,
    `Email rules: plain text, under 125 words, specific to ${lead.companyName}, zero hype.${includeUnsubscribe ? ' Include a polite one-line opt-out sentence.' : ''}`,
    'WhatsApp rules: natural, brief (under 60 words), invites them to reply or hop on Google Meet, no hashtags or spam.',
    'Return ONLY JSON: {"campaignName": "string (short 2-5 word angle)", "emailSubject": "string", "emailBody": "string", "whatsappBody": "string"}.',
  ]
    .filter(Boolean)
    .join('\n');

  const candidates = buildProviderChain(
    parsed.data.provider,
    parsed.data.model,
    parsed.data.autoFailover,
    parsed.data.fallbackChain
  );

  const buildFallbackCampaign = (reason: string) => {
    const firstName = (lead.contactName || '').trim().split(/\s+/)[0] || 'there';
    const serviceLabel = lead.needsWebsite
      ? 'Website Development'
      : lead.recommendedService || 'digital growth services';
    const campaignName = lead.needsWebsite
      ? 'Website Launch Outreach'
      : `${serviceLabel.split(/[&,/]/)[0].trim() || 'Growth'} Outreach`.slice(0, 80);
    const meetNote = meetingLink ? `\n\nQuick call link: ${meetingLink}` : '';
    const optOut = includeUnsubscribe
      ? '\n\nIf this is not relevant right now, just reply "no thanks" and I will stop reaching out.'
      : '';

    const emailSubject =
      mode === 'campaign'
        ? `${lead.needsWebsite ? 'Website idea' : serviceLabel} for ${lead.companyName}`
        : `Following up — quick Google Meet with ${lead.companyName}?`;
    const emailBody =
      mode === 'campaign'
        ? `Hi ${firstName},\n\nI came across ${lead.companyName}${lead.location ? ` in ${lead.location}` : ''} and noticed a strong fit for our ${serviceLabel}.${lead.fitReason ? ` Specifically, ${lead.fitReason}.` : ''}\n\nAt ${companyName}, we help teams turn opportunities like this into measurable results. Would you be open to a brief 15-minute discovery call this week to explore ideas?${meetNote}${optOut}`
        : `Hi ${firstName},\n\nChecking back in on my earlier note regarding ${serviceLabel} for ${lead.companyName}. We would love to share a concise plan tailored to your business in a quick 15-minute Google Meet call.\n\nWould tomorrow or the next day work for you?${meetNote}${optOut}`;
    const whatsappBody =
      mode === 'campaign'
        ? `Hi ${firstName}, reaching out from ${companyName} regarding ${serviceLabel} for ${lead.companyName}. Would you be open to a quick 15-min Google Meet this week?${meetingLink ? ` Link: ${meetingLink}` : ''}`
        : `Hi ${firstName}, following up from ${companyName} about ${serviceLabel} for ${lead.companyName}. Happy to walk through a quick plan on Google Meet—let me know a good slot!${meetingLink ? ` ${meetingLink}` : ''}`;

    return {
      campaignName,
      emailSubject,
      emailBody,
      whatsappBody,
      fallbackUsed: true,
      servedBy: {
        provider: parsed.data.provider || 'gemini',
        model: 'smart-template-fallback',
        failovers: [{ provider: parsed.data.provider || 'gemini', model: parsed.data.model || 'default', reason }],
        groundingUsed: false,
      },
    };
  };

  try {
    const { response, servedBy } = await runWithAiFailover(candidates, {
      systemInstruction:
        systemPrompt ||
        'You create unique, respectful, personalized B2B sales campaigns across Gmail and WhatsApp that convert prospects into Google Meet discovery calls.',
      userPrompt,
      thinkingLevel,
      jsonSchema: {
        type: 'object',
        properties: {
          campaignName: { type: 'string' },
          emailSubject: { type: 'string' },
          emailBody: { type: 'string' },
          whatsappBody: { type: 'string' },
        },
        required: ['campaignName', 'emailSubject', 'emailBody', 'whatsappBody'],
      },
    });

    const result = extractJsonObject<{
      campaignName?: string;
      emailSubject?: string;
      emailBody?: string;
      whatsappBody?: string;
    }>(response.text);
    if (!result?.emailBody || !result?.whatsappBody) {
      res.json(buildFallbackCampaign('AI returned incomplete JSON; used smart template fallback.'));
      return;
    }

    res.json({
      campaignName: (result.campaignName || `${lead.industry || 'Growth'} Outreach`).slice(0, 80),
      emailSubject: result.emailSubject || `Quick idea for ${lead.companyName}`,
      emailBody: result.emailBody,
      whatsappBody: result.whatsappBody,
      servedBy,
    });
  } catch (err) {
    res.json(buildFallbackCampaign(shortErrorReason(err)));
  }
});

// Admin Notification: generate meeting conversion summary for agent owner
const meetingSummarySchema = z.object({
  businessName: z.string().min(1).max(120),
  lead: z.object({
    companyName: z.string().min(1).max(120),
    website: z.string().max(300).optional(),
    industry: z.string().max(80).optional(),
    location: z.string().max(120).optional(),
    contactName: z.string().max(80).optional(),
    contactEmail: z.string().max(180).optional(),
    phone: z.string().max(40).optional(),
    fitReason: z.string().max(300).optional(),
    campaignName: z.string().max(100).optional(),
    followUpCount: z.number().int().min(0).max(20).optional(),
  }),
  meetingTitle: z.string().max(180).optional(),
  meetingStartIso: z.string().max(80).optional(),
  meetingUrl: z.string().max(300).optional(),
  touchHistory: z.string().max(1500).optional(),
  ...aiRoutingFields,
});

app.post('/api/agent/meeting-summary', requireGoogleAuth, async (req, res) => {
  const parsed = meetingSummarySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid meeting summary request.' });
    return;
  }

  const { businessName, lead, meetingTitle, meetingStartIso, meetingUrl, touchHistory } =
    parsed.data;
  const formattedTime = meetingStartIso
    ? new Date(meetingStartIso).toLocaleString()
    : 'Scheduled (see Google Calendar)';

  const userPrompt = [
    `Write a concise internal admin handoff summary because a sales lead moved to a Google Meet call.`,
    `Business: ${businessName}.`,
    `Lead: ${lead.companyName} (${lead.industry || 'Industry TBD'}, ${lead.location || 'Location TBD'}).`,
    `Contact: ${lead.contactName || 'TBD'} | Email: ${lead.contactEmail || 'N/A'} | Phone: ${lead.phone || 'N/A'}.`,
    lead.website ? `Website: ${lead.website}.` : '',
    lead.fitReason ? `Why they fit: ${lead.fitReason}.` : '',
    lead.campaignName ? `Campaign angle: ${lead.campaignName}.` : '',
    `Meeting: ${meetingTitle || 'Discovery Call'} at ${formattedTime}.`,
    meetingUrl ? `Google Meet link: ${meetingUrl}.` : '',
    touchHistory ? `Outreach history:\n${touchHistory}` : 'No prior outreach messages recorded.',
    'Return ONLY JSON: {"subject": "string", "emailSummary": "string (concise executive brief with 3 suggested talking points)", "whatsappSummary": "string (crisp under 85 words for admin phone)"}.',
  ]
    .filter(Boolean)
    .join('\n');

  const candidates = buildProviderChain(
    parsed.data.provider,
    parsed.data.model,
    parsed.data.autoFailover,
    parsed.data.fallbackChain
  );

  const buildFallbackSummary = (reason: string) => ({
    subject: `Meeting Booked: ${lead.companyName}`,
    emailSummary: [
      `Handoff Summary — ${lead.companyName}`,
      `Meeting: ${meetingTitle || 'Discovery Call'} at ${formattedTime}`,
      meetingUrl ? `Google Meet: ${meetingUrl}` : '',
      `Contact: ${lead.contactName || 'TBD'} | ${lead.contactEmail || 'No email'} | ${lead.phone || 'No phone'}`,
      lead.website ? `Website: ${lead.website}` : '',
      lead.campaignName ? `Campaign: ${lead.campaignName}` : '',
      lead.fitReason ? `Fit insight: ${lead.fitReason}` : '',
      `\nSuggested talking points:\n1. Confirm their top goal and timeline.\n2. Walk through how ${businessName} addresses their needs.\n3. Agree on scope and next steps during the call.`,
      touchHistory ? `\nOutreach history:\n${touchHistory}` : '',
    ]
      .filter(Boolean)
      .join('\n'),
    whatsappSummary: `Meeting booked: ${lead.companyName} (${lead.contactName || 'Prospect'}) at ${formattedTime}.${meetingUrl ? ` Meet: ${meetingUrl}` : ''}${lead.phone ? ` Phone: ${lead.phone}` : ''}`,
    fallbackUsed: true,
    servedBy: {
      provider: parsed.data.provider || 'gemini',
      model: 'smart-template-fallback',
      failovers: [{ provider: parsed.data.provider || 'gemini', model: parsed.data.model || 'default', reason }],
      groundingUsed: false,
    },
  });

  try {
    const { response, servedBy } = await runWithAiFailover(candidates, {
      systemInstruction:
        'You write crisp, factual internal sales handoff briefs for business owners preparing for a discovery call.',
      userPrompt,
      thinkingLevel: 'low',
      jsonSchema: {
        type: 'object',
        properties: {
          subject: { type: 'string' },
          emailSummary: { type: 'string' },
          whatsappSummary: { type: 'string' },
        },
        required: ['subject', 'emailSummary', 'whatsappSummary'],
      },
    });

    const result = extractJsonObject<{
      subject?: string;
      emailSummary?: string;
      whatsappSummary?: string;
    }>(response.text);
    if (!result?.emailSummary || !result?.whatsappSummary) {
      res.json(buildFallbackSummary('AI returned incomplete JSON; used standard summary template.'));
      return;
    }

    res.json({
      subject: result.subject || `Meeting Booked: ${lead.companyName}`,
      emailSummary: result.emailSummary,
      whatsappSummary: result.whatsappSummary,
      servedBy,
    });
  } catch (err) {
    res.json(buildFallbackSummary(shortErrorReason(err)));
  }
});

// Inbound Reply Reader: Gmail IMAP (read-only using existing SMTP app password) + stored WhatsApp webhook replies
const checkRepliesSchema = z.object({
  sinceIso: z.string().max(80).optional(),
  matchEmails: z.array(z.string().email().max(180)).max(200).optional(),
  matchPhones: z.array(z.string().max(30)).max(200).optional(),
  smtpUser: z.string().max(180).optional(),
});

app.post('/api/inbox/check-replies', requireGoogleAuth, async (req, res) => {
  const parsed = checkRepliesSchema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid reply check request.' });
    return;
  }

  const smtp = getSmtpConfig();
  const imapUser = (smtp.user || parsed.data.smtpUser || '').trim();
  const imapPass = smtp.pass;
  const minLookback = Date.now() - 24 * 60 * 60 * 1000;
  const parsedSince =
    parsed.data.sinceIso && Number.isFinite(Date.parse(parsed.data.sinceIso))
      ? Date.parse(parsed.data.sinceIso)
      : Date.now() - 48 * 60 * 60 * 1000;
  // Rolling 24h floor ensures no recent reply is skipped; inbound_messages.external_id deduplicates already-seen emails
  const sinceDate = new Date(Math.min(parsedSince, minLookback));

  const emailFilter = new Set(
    (parsed.data.matchEmails || []).map((e) => e.trim().toLowerCase()).filter(Boolean)
  );
  const phoneFilter = new Set(
    (parsed.data.matchPhones || []).map((p) => p.replace(/[^\d]/g, '').slice(-10)).filter(Boolean)
  );

  const replies: Array<{
    id: string;
    channel: 'email' | 'whatsapp';
    sender: string;
    subject: string;
    body: string;
    receivedAt: string;
  }> = [];

  let imapConfigured = Boolean(imapUser && imapPass);
  let imapError: string | undefined;

  if (imapConfigured) {
    const client = new ImapFlow({
      host: 'imap.gmail.com',
      port: 993,
      secure: true,
      auth: { user: imapUser, pass: imapPass },
      logger: false,
    });
    try {
      await withTimeout(client.connect(), 12_000, 'Gmail IMAP connect');
      const lock = await client.getMailboxLock('INBOX');
      try {
        const uids = (await client.search({ since: sinceDate }, { uid: true })) || [];
        const recentUids = uids.slice(-30);
        for (const uid of recentUids) {
          const msg = await client.fetchOne(uid, { source: true, envelope: true, internalDate: true }, { uid: true });
          if (!msg || !msg.source) continue;
          const fromAddr = msg.envelope?.from?.[0]?.address?.toLowerCase() || '';
          if (!fromAddr || fromAddr === imapUser.toLowerCase()) continue;
          if (emailFilter.size > 0 && !emailFilter.has(fromAddr)) continue;

          const parsedMail = await simpleParser(msg.source);
          const textBody = (parsedMail.text || '').trim().slice(0, 2000);
          if (!textBody) continue;
          // Strip quoted reply history lines for clean mindset analysis
          const cleanBody = textBody
            .split(/\r?\n/)
            .filter((line) => !line.trim().startsWith('>'))
            .join('\n')
            .split(/\nOn .+ wrote:\s*$/im)[0]
            .trim()
            .slice(0, 1500);

          const receivedAt =
            parsedMail.date instanceof Date
              ? parsedMail.date.toISOString()
              : msg.internalDate instanceof Date
              ? msg.internalDate.toISOString()
              : new Date().toISOString();

          const messageKey = parsedMail.messageId || `imap-${uid}-${receivedAt}`;
          const isNew = await storeInboundMessage({
            externalId: messageKey,
            channel: 'email',
            sender: fromAddr,
            subject: parsedMail.subject || msg.envelope?.subject || '',
            body: cleanBody || textBody,
            receivedAt,
          });
          if (isNew) {
            // Pull back immediately via listUnprocessedInboundMessages below
          }
        }
      } finally {
        lock.release();
      }
      await client.logout().catch(() => {});
    } catch (err) {
      imapError = err instanceof Error ? err.message : 'Unable to check Gmail IMAP inbox.';
      await client.logout().catch(() => {});
    }
  }

  // Pull all unprocessed inbound messages (both IMAP email and WhatsApp webhook) from PGlite
  const queued = await listUnprocessedInboundMessages();
  for (const item of queued) {
    if (item.channel === 'email') {
      const addr = item.sender.toLowerCase();
      if (emailFilter.size > 0 && !emailFilter.has(addr)) continue;
    } else {
      const tail = item.sender.replace(/[^\d]/g, '').slice(-10);
      if (phoneFilter.size > 0 && !phoneFilter.has(tail)) continue;
    }
    replies.push({
      id: item.id,
      channel: item.channel,
      sender: item.sender,
      subject: item.subject || '',
      body: item.body,
      receivedAt: item.receivedAt,
    });
  }

  res.json({
    imapConfigured,
    imapError,
    whatsappWebhookConfigured: Boolean(cleanSecret(process.env.WHATSAPP_VERIFY_TOKEN)),
    replies,
  });
});

app.post('/api/inbox/mark-processed', requireGoogleAuth, async (req, res) => {
  const parsed = z.object({ ids: z.array(z.string().min(1).max(120)).max(100) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid message IDs.' });
    return;
  }
  await markInboundMessagesProcessed(parsed.data.ids);
  res.json({ ok: true });
});

// Meta WhatsApp Cloud API Inbound Webhook (GET verify challenge + POST incoming messages)
app.get('/api/webhooks/whatsapp', (req, res) => {
  const mode = String(req.query['hub.mode'] || '');
  const token = String(req.query['hub.verify_token'] || '');
  const challenge = String(req.query['hub.challenge'] || '');
  const expected = cleanSecret(process.env.WHATSAPP_VERIFY_TOKEN);
  if (mode === 'subscribe' && expected && token === expected) {
    res.status(200).send(challenge);
    return;
  }
  res.status(403).json({ error: 'Webhook verification failed.' });
});

app.post('/api/webhooks/whatsapp', async (req, res) => {
  // Always return 200 promptly to Meta Cloud API after safely recording text messages
  try {
    const entries = Array.isArray(req.body?.entry) ? req.body.entry : [];
    for (const entry of entries) {
      const changes = Array.isArray(entry?.changes) ? entry.changes : [];
      for (const change of changes) {
        const messages = Array.isArray(change?.value?.messages) ? change.value.messages : [];
        for (const msg of messages) {
          const from = typeof msg?.from === 'string' ? msg.from : '';
          const body =
            typeof msg?.text?.body === 'string'
              ? msg.text.body
              : typeof msg?.button?.text === 'string'
              ? msg.button.text
              : typeof msg?.interactive?.button_reply?.title === 'string'
              ? msg.interactive.button_reply.title
              : '';
          if (!from || !body.trim()) continue;
          const externalId = typeof msg?.id === 'string' ? `wa-${msg.id}` : null;
          const tsSec = Number(msg?.timestamp);
          const receivedAt = Number.isFinite(tsSec) && tsSec > 0
            ? new Date(tsSec * 1000).toISOString()
            : new Date().toISOString();
          await storeInboundMessage({
            externalId,
            channel: 'whatsapp',
            sender: from.startsWith('+') ? from : `+${from}`,
            subject: '',
            body: body.trim(),
            receivedAt,
          });
        }
      }
    }
  } catch (err) {
    console.error('WhatsApp webhook error:', err instanceof Error ? err.message : 'unknown');
  }
  res.status(200).json({ received: true });
});

// Client Mindset Analysis & Meeting-Conversion Reply AI
const analyzeReplySchema = z.object({
  channel: z.enum(['email', 'whatsapp']),
  businessName: z.string().min(1).max(120),
  businessSummary: z.string().max(1500).optional(),
  systemPrompt: z.string().max(4000).optional(),
  meetingLink: z.string().max(300).optional(),
  inboundSubject: z.string().max(240).optional(),
  inboundMessage: z.string().min(1).max(3000),
  conversationHistory: z.string().max(2500).optional(),
  lead: z.object({
    companyName: z.string().min(1).max(120),
    website: z.string().max(300).optional(),
    industry: z.string().max(80).optional(),
    contactName: z.string().max(80).optional(),
    recommendedService: z.string().max(120).optional(),
    auditWeaknesses: z.array(z.string().max(260)).max(5).optional(),
  }),
  ...aiRoutingFields,
});

app.post('/api/agent/analyze-reply', requireGoogleAuth, async (req, res) => {
  const parsed = analyzeReplySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid reply analysis request.' });
    return;
  }
  const {
    channel,
    businessName,
    businessSummary = '',
    systemPrompt = '',
    meetingLink = '',
    inboundSubject = '',
    inboundMessage,
    conversationHistory = '',
    lead,
  } = parsed.data;

  const lower = inboundMessage.toLowerCase();
  const buildFallbackReply = (reason: string) => {
    const firstName = (lead.contactName || '').trim().split(/\s+/)[0] || 'there';
    const isOptOut = /\b(unsubscribe|stop|remove me|not interested|no thanks|don'?t contact|wrong number)\b/.test(lower);
    const isMeetingAgreed = /\b(yes.*(meet|call|slot|tomorrow|today)|book.*(call|meet)|let'?s meet|sounds good|send invite|schedule.*call|ok for call)\b/.test(lower);
    const isBusy = /\b(busy|later|next week|call me next|traveling|not now)\b/.test(lower);
    const isQuestion = /\?|price|cost|budget|how much|details|portfolio|charges|rate/.test(lower);

    const mindset = isOptOut
      ? 'not-interested'
      : isMeetingAgreed
      ? 'meeting-agreed'
      : isBusy
      ? 'busy'
      : isQuestion
      ? 'question'
      : 'interested';
    const mindsetSummary = isOptOut
      ? 'Client asked to opt out or declined further outreach.'
      : isMeetingAgreed
      ? 'Client agreed to a meeting / discovery call.'
      : isBusy
      ? 'Client is interested or neutral but currently busy.'
      : isQuestion
      ? 'Client asked a question (pricing, scope, or details) before committing.'
      : 'Client responded positively — good opportunity to convert to a Google Meet.';

    const meetLine = meetingLink ? ` Here is our Google Meet link: ${meetingLink}` : '';
    const replyBody = isOptOut
      ? `Hi ${firstName},\n\nThanks for letting me know — I will stop reaching out. Wishing ${lead.companyName} all the best!\n\nBest,\n${businessName}`
      : isMeetingAgreed
      ? `Hi ${firstName},\n\nAwesome! I am scheduling a quick 15-minute Google Meet so we can walk through how ${businessName} can help ${lead.companyName}.${meetLine}\n\nLooking forward to speaking with you.`
      : isBusy
      ? `Hi ${firstName},\n\nCompletely understand! Would a brief 15-minute Google Meet next week work better? Just reply with a convenient time and I will send the invite.${meetLine}`
      : `Hi ${firstName},\n\nGreat question — we tailor our ${lead.recommendedService || 'plan'} specifically to ${lead.companyName}'s goals and budget. The fastest way to share clear options and pricing is a quick 15-minute Google Meet.${meetLine}\n\nWould tomorrow or the next day work for you?`;

    return {
      mindset,
      mindsetSummary,
      replySubject: inboundSubject ? (inboundSubject.startsWith('Re:') ? inboundSubject : `Re: ${inboundSubject}`) : `Re: ${businessName} × ${lead.companyName}`,
      replyBody,
      whatsappReply: isOptOut
        ? `Understood, ${firstName}. I won't follow up further — wishing ${lead.companyName} the best!`
        : isMeetingAgreed
        ? `Great! Booking a quick 15-min Google Meet for ${lead.companyName}.${meetLine}`
        : `Hi ${firstName}, happy to share clear details & options tailored for ${lead.companyName} on a quick 15-min Google Meet. What time works tomorrow?${meetLine}`,
      shouldBookMeeting: isMeetingAgreed,
      shouldStopOutreach: isOptOut,
      suggestedMeetingStartIso: '',
      fallbackUsed: true,
      servedBy: {
        provider: parsed.data.provider || 'gemini',
        model: 'smart-reply-fallback',
        failovers: [{ provider: parsed.data.provider || 'gemini', model: parsed.data.model || 'default', reason }],
        groundingUsed: false,
      },
    };
  };

  const candidates = buildProviderChain(
    parsed.data.provider,
    parsed.data.model,
    parsed.data.autoFailover,
    parsed.data.fallbackChain
  );

  const userPrompt = [
    `Analyze a real client reply on ${channel.toUpperCase()} and write the best human, empathetic reply that converts them into a Google Meet discovery call.`,
    `Our business: ${businessName}. ${businessSummary}`,
    `Lead: ${lead.companyName} (${lead.industry || 'General'}). Contact: ${lead.contactName || 'Prospect'}.`,
    lead.recommendedService ? `Service pitched: ${lead.recommendedService}.` : '',
    Array.isArray(lead.auditWeaknesses) && lead.auditWeaknesses.length
      ? `Weaknesses found on their digital presence: ${lead.auditWeaknesses.join('; ')}`
      : '',
    conversationHistory ? `Recent conversation:\n${conversationHistory}` : '',
    `Client's latest reply:\n"${inboundMessage}"`,
    meetingLink ? `Optional Google Meet link: ${meetingLink}` : '',
    `Rules:
- Read the client's mindset honestly: interested | question | objection | busy | not-interested | meeting-agreed.
- If they decline/unsubscribe/say stop, set shouldStopOutreach=true and send a polite closing note.
- If they agree to meet or suggest a time, set shouldBookMeeting=true.
- Reply warmly, answer their exact question/concern first, then gently invite them to a 15-minute Google Meet.
- Current UTC time: ${new Date().toISOString()} (only populate suggestedMeetingStartIso if they explicitly proposed a date/time).`,
    'Return ONLY JSON: {"mindset":"interested|question|objection|busy|not-interested|meeting-agreed","mindsetSummary":"string","replySubject":"string","replyBody":"string","whatsappReply":"string (under 55 words)","shouldBookMeeting":boolean,"shouldStopOutreach":boolean,"suggestedMeetingStartIso":"string or empty"}',
  ]
    .filter(Boolean)
    .join('\n');

  try {
    const { response, servedBy } = await runWithAiFailover(candidates, {
      systemInstruction:
        systemPrompt ||
        'You are a consultative, empathetic B2B sales advisor who understands buyer mindset and converts replies into Google Meet calls without being pushy.',
      userPrompt,
      thinkingLevel: 'low',
      jsonSchema: {
        type: 'object',
        properties: {
          mindset: { type: 'string' },
          mindsetSummary: { type: 'string' },
          replySubject: { type: 'string' },
          replyBody: { type: 'string' },
          whatsappReply: { type: 'string' },
          shouldBookMeeting: { type: 'boolean' },
          shouldStopOutreach: { type: 'boolean' },
          suggestedMeetingStartIso: { type: 'string' },
        },
        required: [
          'mindset',
          'mindsetSummary',
          'replySubject',
          'replyBody',
          'whatsappReply',
          'shouldBookMeeting',
          'shouldStopOutreach',
        ],
      },
    });

    const result = extractJsonObject<{
      mindset?: string;
      mindsetSummary?: string;
      replySubject?: string;
      replyBody?: string;
      whatsappReply?: string;
      shouldBookMeeting?: boolean;
      shouldStopOutreach?: boolean;
      suggestedMeetingStartIso?: string;
    }>(response.text);

    const validMindsets = new Set([
      'interested',
      'question',
      'objection',
      'busy',
      'not-interested',
      'meeting-agreed',
    ]);
    if (!result?.replyBody || !result?.whatsappReply) {
      res.json(buildFallbackReply('Incomplete JSON from AI; used smart reply fallback.'));
      return;
    }

    res.json({
      mindset: validMindsets.has(String(result.mindset)) ? result.mindset : 'interested',
      mindsetSummary: result.mindsetSummary || 'Client replied to outreach.',
      replySubject:
        result.replySubject ||
        (inboundSubject ? (inboundSubject.startsWith('Re:') ? inboundSubject : `Re: ${inboundSubject}`) : `Re: ${lead.companyName}`),
      replyBody: result.replyBody,
      whatsappReply: result.whatsappReply,
      shouldBookMeeting: Boolean(result.shouldBookMeeting),
      shouldStopOutreach: Boolean(result.shouldStopOutreach),
      suggestedMeetingStartIso: result.suggestedMeetingStartIso || '',
      servedBy,
    });
  } catch (err) {
    res.json(buildFallbackReply(shortErrorReason(err)));
  }
});

// Outbound CRM Webhook Dispatcher (SSRF-hardened + optional HMAC-SHA256 signing)
const BLOCKED_CUSTOM_HEADERS = new Set([
  'host',
  'content-length',
  'connection',
  'transfer-encoding',
  'cookie',
  'origin',
  'referer',
]);

const webhookDispatchSchema = z.object({
  url: z.string().min(8).max(500),
  event: z.enum([
    'webhook.test',
    'agent.profile_created',
    'lead.discovered',
    'outreach.sent',
    'meeting.scheduled',
  ]),
  crmLabel: z.string().max(80).optional(),
  customHeaderName: z.string().max(64).optional(),
  customHeaderValue: z.string().max(200).optional(),
  payload: z.record(z.string(), z.unknown()).optional(),
});

async function dispatchWebhook(
  input: z.infer<typeof webhookDispatchSchema>,
  userEmail: string
): Promise<{ ok: boolean; httpStatus?: number; responseSnippet?: string; error?: string }> {
  const urlCheck = await validatePublicUrl(input.url, true);
  if (!urlCheck.ok) {
    return { ok: false, error: urlCheck.error };
  }

  const envelope = {
    id: crypto.randomUUID(),
    event: input.event,
    source: 'sales-agent',
    crm: input.crmLabel || 'CRM Webhook',
    triggeredBy: userEmail,
    timestamp: new Date().toISOString(),
    data: input.payload || {},
  };

  const rawBody = JSON.stringify(envelope);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'User-Agent': 'SalesAgent-Webhook/1.0',
    'X-SalesAgent-Event': input.event,
    'X-SalesAgent-Delivery': envelope.id,
  };

  const signingSecret = getWebhookSigningSecret();
  if (signingSecret) {
    const sig = crypto.createHmac('sha256', signingSecret).update(rawBody).digest('hex');
    headers['X-SalesAgent-Signature'] = `sha256=${sig}`;
  }

  const customName = (input.customHeaderName || '').trim();
  const customValue = sanitizeHeaderValue(input.customHeaderValue || '');
  if (
    customName &&
    customValue &&
    /^[a-zA-Z0-9-]+$/.test(customName) &&
    !BLOCKED_CUSTOM_HEADERS.has(customName.toLowerCase())
  ) {
    headers[customName] = customValue;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const webhookRes = await fetch(urlCheck.url, {
      method: 'POST',
      signal: controller.signal,
      redirect: 'manual',
      headers,
      body: rawBody,
    });
    const text = await webhookRes.text().catch(() => '');
    if (!webhookRes.ok) {
      return {
        ok: false,
        httpStatus: webhookRes.status,
        error: `Endpoint responded with HTTP ${webhookRes.status}${text ? `: ${text.slice(0, 120)}` : ''}`,
      };
    }
    return {
      ok: true,
      httpStatus: webhookRes.status,
      responseSnippet: text.slice(0, 180),
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Webhook delivery failed.',
    };
  } finally {
    clearTimeout(timer);
  }
}

app.post('/api/webhooks/test', requireGoogleAuth, async (req: AuthenticatedRequest, res) => {
  const parsed = webhookDispatchSchema.safeParse({ ...req.body, event: 'webhook.test' });
  if (!parsed.success) {
    res.status(400).json({ error: 'Please enter a valid CRM webhook URL.' });
    return;
  }
  const result = await dispatchWebhook(parsed.data, req.authUser?.email || '');
  if (!result.ok) {
    res.status(502).json({
      ok: false,
      httpStatus: result.httpStatus,
      error: result.error || 'Webhook test failed.',
    });
    return;
  }
  res.json(result);
});

app.post('/api/webhooks/dispatch', requireGoogleAuth, async (req: AuthenticatedRequest, res) => {
  const parsed = webhookDispatchSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid webhook payload or URL.' });
    return;
  }
  const result = await dispatchWebhook(parsed.data, req.authUser?.email || '');
  if (!result.ok) {
    res.status(502).json({
      ok: false,
      httpStatus: result.httpStatus,
      error: result.error || 'Webhook delivery failed.',
    });
    return;
  }
  res.json(result);
});

// Gmail SMTP: verify connection (accepts optional non-secret host/port/user overrides; password ALWAYS from process.env)
const smtpVerifySchema = z.object({
  host: z.string().min(3).max(160).optional(),
  port: z.number().int().min(1).max(65535).optional(),
  user: z.string().email().max(180).optional().or(z.literal('')),
});

async function resolveSmtpHostAndPort(overrideHost?: string, overridePort?: number) {
  const base = getSmtpConfig();
  // When server secrets (GMAIL_SMTP_USER + GMAIL_SMTP_APP_PASSWORD) are configured,
  // never let stale client defaults override host/port/user.
  const serverLocked = Boolean(base.user && base.pass);
  const host = (serverLocked ? base.host : overrideHost || base.host || 'smtp.gmail.com').trim();
  if (isPrivateOrBlockedHost(host)) {
    throw new Error('Private or local SMTP hosts are not permitted.');
  }
  const addresses = await dns.lookup(host, { all: true });
  if (!addresses.length || addresses.some((a) => isBlockedIp(a.address))) {
    throw new Error('SMTP host resolves to a restricted network address.');
  }
  const port = serverLocked
    ? base.port
    : overridePort && Number.isFinite(overridePort) && overridePort > 0 && overridePort < 65536
    ? overridePort
    : base.port;
  return { host, port, pass: base.pass, envUser: base.user };
}

app.post('/api/smtp/verify', requireGoogleAuth, async (req, res) => {
  const parsed = smtpVerifySchema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Please enter a valid SMTP host, port, and sender email.' });
    return;
  }

  let resolved: { host: string; port: number; pass: string; envUser: string };
  try {
    resolved = await resolveSmtpHostAndPort(parsed.data.host, parsed.data.port);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid SMTP host.' });
    return;
  }

  const user = (resolved.envUser || parsed.data.user || '').trim();
  if (!user || !resolved.pass) {
    res.status(400).json({
      error:
        'Set GMAIL_SMTP_APP_PASSWORD (and GMAIL_SMTP_USER if not entered here) in AI Studio Secrets.',
    });
    return;
  }

  try {
    const transporter = nodemailer.createTransport({
      host: resolved.host,
      port: resolved.port,
      secure: resolved.port === 465,
      auth: { user, pass: resolved.pass },
    });
    await transporter.verify();
    res.json({ ok: true, message: `Verified SMTP connection to ${resolved.host}:${resolved.port}.` });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'SMTP verification failed';
    res.status(502).json({ error: `SMTP connection failed: ${msg.slice(0, 180)}` });
  }
});

// Gmail SMTP: send real email
const smtpSendSchema = z.object({
  to: z.string().email().max(180),
  subject: z.string().min(1).max(200),
  body: z.string().min(1).max(5000),
  senderName: z.string().max(100).optional(),
  replyTo: z.string().email().max(180).optional().or(z.literal('')),
  host: z.string().min(3).max(160).optional(),
  port: z.number().int().min(1).max(65535).optional(),
  user: z.string().email().max(180).optional().or(z.literal('')),
});

app.post('/api/smtp/send', requireGoogleAuth, async (req, res) => {
  const parsed = smtpSendSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please provide a valid recipient email, subject, and message body.' });
    return;
  }

  let resolved: { host: string; port: number; pass: string; envUser: string };
  try {
    resolved = await resolveSmtpHostAndPort(parsed.data.host, parsed.data.port);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid SMTP host.' });
    return;
  }

  const user = (resolved.envUser || parsed.data.user || '').trim();
  if (!user || !resolved.pass) {
    res.status(400).json({
      error:
        'Set GMAIL_SMTP_APP_PASSWORD (and GMAIL_SMTP_USER if not entered here) in AI Studio Secrets.',
    });
    return;
  }

  const safeName = sanitizeHeaderValue(parsed.data.senderName || 'Sales Agent');
  const safeSubject = sanitizeHeaderValue(parsed.data.subject);
  const requestedReplyTo = (parsed.data.replyTo || '').trim();
  const isStaleDefaultReplyTo =
    requestedReplyTo.toLowerCase() === 'support@kritatechnosolutions.com';
  const safeReplyTo =
    resolved.envUser && resolved.pass && (!requestedReplyTo || isStaleDefaultReplyTo)
      ? sanitizeHeaderValue(resolved.envUser)
      : requestedReplyTo
      ? sanitizeHeaderValue(requestedReplyTo)
      : undefined;

  try {
    const transporter = nodemailer.createTransport({
      host: resolved.host,
      port: resolved.port,
      secure: resolved.port === 465,
      auth: { user, pass: resolved.pass },
    });

    const info = await transporter.sendMail({
      from: `"${safeName.replace(/"/g, '')}" <${user}>`,
      to: sanitizeHeaderValue(parsed.data.to),
      replyTo: safeReplyTo,
      subject: safeSubject,
      text: parsed.data.body,
    });

    res.json({ ok: true, messageId: info.messageId });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unable to send email';
    res.status(502).json({ error: `Email delivery failed: ${msg.slice(0, 180)}` });
  }
});

// Meta WhatsApp Cloud API: verify (accepts optional non-secret phoneNumberId override; token ALWAYS from process.env)
const whatsappVerifySchema = z.object({
  phoneNumberId: z.string().regex(/^\d{5,25}$/, 'Phone Number ID must contain digits only.').optional().or(z.literal('')),
});

app.post('/api/whatsapp/verify', requireGoogleAuth, async (req, res) => {
  const parsed = whatsappVerifySchema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Phone Number ID must contain digits only.' });
    return;
  }

  const wa = getWhatsAppConfig();
  const phoneNumberId = (parsed.data.phoneNumberId || wa.phoneNumberId).trim();
  if (!wa.token || !phoneNumberId || !/^\d+$/.test(phoneNumberId)) {
    res.status(400).json({
      error:
        'Enter your Phone Number ID in Settings and add WHATSAPP_ACCESS_TOKEN in AI Studio Secrets.',
    });
    return;
  }

  try {
    const verifyRes = await fetch(
      `https://graph.facebook.com/v21.0/${phoneNumberId}?fields=display_phone_number,verified_name`,
      { headers: { Authorization: `Bearer ${wa.token}` } }
    );
    const data = (await verifyRes.json()) as {
      display_phone_number?: string;
      verified_name?: string;
      error?: { message?: string };
    };
    if (!verifyRes.ok) {
      res.status(502).json({
        error: formatMetaTokenError(data.error?.message, 'Meta WhatsApp verification failed.'),
      });
      return;
    }
    res.json({
      ok: true,
      displayPhoneNumber: data.display_phone_number || '',
      verifiedName: data.verified_name || '',
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unable to reach Meta WhatsApp API';
    res.status(502).json({ error: msg });
  }
});

// Meta WhatsApp Cloud API: send text message
const whatsappSendSchema = z.object({
  to: z.string().regex(/^\+?\d{7,16}$/, 'Enter phone number in E.164 format (digits only, e.g. +14155550123).'),
  body: z.string().min(1).max(2000),
  phoneNumberId: z.string().regex(/^\d{5,25}$/, 'Phone Number ID must contain digits only.').optional().or(z.literal('')),
});

app.post('/api/whatsapp/send', requireGoogleAuth, async (req, res) => {
  const parsed = whatsappSendSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Enter a valid WhatsApp recipient number (E.164 format) and message.' });
    return;
  }

  const wa = getWhatsAppConfig();
  const phoneNumberId = (parsed.data.phoneNumberId || wa.phoneNumberId).trim();
  if (!wa.token || !phoneNumberId || !/^\d+$/.test(phoneNumberId)) {
    res.status(400).json({
      error:
        'Enter your Phone Number ID in Settings and add WHATSAPP_ACCESS_TOKEN in AI Studio Secrets.',
    });
    return;
  }

  const normalizedPhone = parsed.data.to.replace(/^\+/, '');
  try {
    const waRes = await fetch(`https://graph.facebook.com/v21.0/${phoneNumberId}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${wa.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: normalizedPhone,
        type: 'text',
        text: { body: parsed.data.body },
      }),
    });
    const data = (await waRes.json()) as {
      messages?: Array<{ id?: string }>;
      error?: { message?: string };
    };
    if (!waRes.ok) {
      res.status(502).json({
        error: formatMetaTokenError(data.error?.message, 'WhatsApp send failed.'),
      });
      return;
    }
    res.json({ ok: true, messageId: data.messages?.[0]?.id || '' });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unable to send WhatsApp message';
    res.status(502).json({ error: msg });
  }
});

// Google Calendar: list upcoming events
app.get('/api/google/calendar/events', requireGoogleAuth, requireGoogleWorkspaceToken, async (req: AuthenticatedRequest, res) => {
  try {
    const url = new URL('https://www.googleapis.com/calendar/v3/calendars/primary/events');
    url.searchParams.set('timeMin', new Date().toISOString());
    url.searchParams.set('singleEvents', 'true');
    url.searchParams.set('orderBy', 'startTime');
    url.searchParams.set('maxResults', '25');

    const gRes = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${req.accessToken}` },
    });
    const data = (await gRes.json()) as { items?: unknown[]; error?: { message?: string } };
    if (!gRes.ok) {
      res.status(gRes.status).json({
        error:
          gRes.status === 401
            ? 'Your Google Calendar/Meet access expired (1-hour limit). Click Reconnect Google to refresh without signing out.'
            : data.error?.message || 'Failed to load Calendar events.',
        ...(gRes.status === 401 ? { googleAuthRequired: true } : {}),
      });
      return;
    }
    res.json({ events: data.items || [] });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Calendar request failed.' });
  }
});

// Google Calendar: free/busy
const freeBusySchema = z.object({
  timeMin: z.string().datetime(),
  timeMax: z.string().datetime(),
});

app.post('/api/google/calendar/freebusy', requireGoogleAuth, requireGoogleWorkspaceToken, async (req: AuthenticatedRequest, res) => {
  const parsed = freeBusySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please provide valid start and end timestamps.' });
    return;
  }

  try {
    const gRes = await fetch('https://www.googleapis.com/calendar/v3/freeBusy', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${req.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        timeMin: parsed.data.timeMin,
        timeMax: parsed.data.timeMax,
        items: [{ id: 'primary' }],
      }),
    });
    const data = (await gRes.json()) as {
      calendars?: { primary?: { busy?: Array<{ start: string; end: string }> } };
      error?: { message?: string };
    };
    if (!gRes.ok) {
      res.status(gRes.status).json({
        error:
          gRes.status === 401
            ? 'Your Google Calendar/Meet access expired (1-hour limit). Click Reconnect Google to refresh without signing out.'
            : data.error?.message || 'Failed to check availability.',
        ...(gRes.status === 401 ? { googleAuthRequired: true } : {}),
      });
      return;
    }
    res.json({ busy: data.calendars?.primary?.busy || [] });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Free/busy request failed.' });
  }
});

// Google Calendar: create event with Google Meet link
const createEventSchema = z.object({
  summary: z.string().min(1).max(200),
  description: z.string().max(2000).optional(),
  startIso: z.string().datetime(),
  endIso: z.string().datetime(),
  attendeeEmail: z.string().email().max(180).optional().or(z.literal('')),
  timeZone: z.string().max(80).optional(),
});

app.post('/api/google/calendar/events', requireGoogleAuth, requireGoogleWorkspaceToken, async (req: AuthenticatedRequest, res) => {
  const parsed = createEventSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please provide a valid meeting title, time range, and optional attendee email.' });
    return;
  }

  const startMs = Date.parse(parsed.data.startIso);
  const endMs = Date.parse(parsed.data.endIso);
  if (endMs <= startMs) {
    res.status(400).json({ error: 'Meeting end time must be after the start time.' });
    return;
  }

  const body: Record<string, unknown> = {
    summary: parsed.data.summary,
    description: parsed.data.description || '',
    start: { dateTime: parsed.data.startIso, timeZone: parsed.data.timeZone || 'UTC' },
    end: { dateTime: parsed.data.endIso, timeZone: parsed.data.timeZone || 'UTC' },
    conferenceData: {
      createRequest: {
        requestId: crypto.randomUUID(),
        conferenceSolutionKey: { type: 'hangoutsMeet' },
      },
    },
  };
  if (parsed.data.attendeeEmail) {
    body.attendees = [{ email: parsed.data.attendeeEmail }];
  }

  try {
    const gRes = await fetch(
      'https://www.googleapis.com/calendar/v3/calendars/primary/events?conferenceDataVersion=1&sendUpdates=all',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${req.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      }
    );
    const data = (await gRes.json()) as { id?: string; error?: { message?: string } };
    if (!gRes.ok) {
      res.status(gRes.status).json({
        error:
          gRes.status === 401
            ? 'Your Google Calendar/Meet access expired (1-hour limit). Click Reconnect Google to refresh without signing out.'
            : data.error?.message || 'Failed to schedule Calendar event.',
        ...(gRes.status === 401 ? { googleAuthRequired: true } : {}),
      });
      return;
    }
    res.json({ event: data });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Unable to create Calendar event.' });
  }
});

// Google Calendar: delete event
app.delete('/api/google/calendar/events/:eventId', requireGoogleAuth, requireGoogleWorkspaceToken, async (req: AuthenticatedRequest, res) => {
  const eventId = req.params.eventId;
  if (!eventId || !/^[a-zA-Z0-9_-]{3,200}$/.test(eventId)) {
    res.status(400).json({ error: 'Invalid calendar event ID.' });
    return;
  }

  try {
    const gRes = await fetch(
      `https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(eventId)}?sendUpdates=all`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${req.accessToken}` },
      }
    );
    if (!gRes.ok && gRes.status !== 204) {
      const data = (await gRes.json().catch(() => ({}))) as { error?: { message?: string } };
      res.status(gRes.status).json({
        error:
          gRes.status === 401
            ? 'Your Google Calendar/Meet access expired (1-hour limit). Click Reconnect Google to refresh without signing out.'
            : data.error?.message || 'Failed to delete Calendar event.',
        ...(gRes.status === 401 ? { googleAuthRequired: true } : {}),
      });
      return;
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Unable to delete event.' });
  }
});

// Google Meet: instant meeting space
app.post('/api/google/meet/spaces', requireGoogleAuth, requireGoogleWorkspaceToken, async (req: AuthenticatedRequest, res) => {
  try {
    const gRes = await fetch('https://meet.googleapis.com/v2/spaces', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${req.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({}),
    });
    const data = (await gRes.json()) as {
      name?: string;
      meetingUri?: string;
      meetingCode?: string;
      error?: { message?: string };
    };
    if (!gRes.ok) {
      res.status(gRes.status).json({
        error:
          gRes.status === 401
            ? 'Your Google Calendar/Meet access expired (1-hour limit). Click Reconnect Google to refresh without signing out.'
            : data.error?.message || 'Failed to create Google Meet space.',
        ...(gRes.status === 401 ? { googleAuthRequired: true } : {}),
      });
      return;
    }
    res.json({ space: data });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Unable to create Google Meet link.' });
  }
});

// ============================================================
// Embedded PGlite Database & System File Storage Routes
// ============================================================

app.get('/api/storage/info', requireGoogleAuth, async (req: AuthenticatedRequest, res) => {
  const userKey = req.authUser?.sub;
  if (!userKey) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  try {
    const summary = await getStorageSummary(userKey);
    res.json(summary);
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Unable to read local database status.',
    });
  }
});

app.get('/api/storage/workspace', requireGoogleAuth, async (req: AuthenticatedRequest, res) => {
  const userKey = req.authUser?.sub;
  if (!userKey) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  try {
    const result = await loadWorkspaceFromDb(userKey);
    res.json(result);
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Unable to load workspace from PGlite.',
    });
  }
});

const workspaceSaveSchema = z.object({
  state: z.record(z.string(), z.unknown()),
});

app.put('/api/storage/workspace', requireGoogleAuth, async (req: AuthenticatedRequest, res) => {
  const userKey = req.authUser?.sub;
  if (!userKey) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const parsed = workspaceSaveSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid workspace payload.' });
    return;
  }
  try {
    const saved = await saveWorkspaceToDb(userKey, parsed.data.state);
    res.json({ ok: true, updatedAt: saved.updatedAt });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Unable to save workspace to PGlite.',
    });
  }
});

app.get('/api/files', requireGoogleAuth, async (req: AuthenticatedRequest, res) => {
  const userKey = req.authUser?.sub;
  if (!userKey) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const leadId = typeof req.query.leadId === 'string' ? req.query.leadId.trim().slice(0, 100) : undefined;
  try {
    const files = await listStoredFiles(userKey, leadId || undefined);
    res.json({ files });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Unable to list stored files.',
    });
  }
});

const fileUploadSchema = z.object({
  name: z.string().min(1).max(160),
  mimeType: z.string().max(120).optional(),
  category: z.string().max(40).optional(),
  leadId: z.string().max(100).optional(),
  contentBase64: z.string().min(1).max(Math.ceil((MAX_UPLOAD_BYTES * 4) / 3) + 64),
});

app.post('/api/files/upload', requireGoogleAuth, async (req: AuthenticatedRequest, res) => {
  const userKey = req.authUser?.sub;
  if (!userKey) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const parsed = fileUploadSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please provide a valid file (max 5 MB).' });
    return;
  }
  try {
    const rawBase64 = parsed.data.contentBase64.includes(',')
      ? parsed.data.contentBase64.split(',').pop() || ''
      : parsed.data.contentBase64;
    const buffer = Buffer.from(rawBase64, 'base64');
    const saved = await saveStoredFile({
      userKey,
      originalName: parsed.data.name,
      mimeType: parsed.data.mimeType || 'application/octet-stream',
      category: parsed.data.category || 'general',
      leadId: parsed.data.leadId || null,
      buffer,
    });
    res.status(201).json({ file: saved });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'File upload failed.',
    });
  }
});

app.get('/api/files/:fileId/download', requireGoogleAuth, async (req: AuthenticatedRequest, res) => {
  const userKey = req.authUser?.sub;
  if (!userKey) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const fileId = req.params.fileId;
  if (!fileId || !/^[a-zA-Z0-9-]{8,80}$/.test(fileId)) {
    res.status(400).json({ error: 'Invalid file ID.' });
    return;
  }
  try {
    const record = await getStoredFileForDownload(userKey, fileId);
    if (!record) {
      res.status(404).json({ error: 'File not found.' });
      return;
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Type', record.mimeType || 'application/octet-stream');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${encodeURIComponent(record.originalName)}"`
    );
    fs.createReadStream(record.fullPath).pipe(res);
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Unable to download file.',
    });
  }
});

app.delete('/api/files/:fileId', requireGoogleAuth, async (req: AuthenticatedRequest, res) => {
  const userKey = req.authUser?.sub;
  if (!userKey) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const fileId = req.params.fileId;
  if (!fileId || !/^[a-zA-Z0-9-]{8,80}$/.test(fileId)) {
    res.status(400).json({ error: 'Invalid file ID.' });
    return;
  }
  try {
    const deleted = await deleteStoredFile(userKey, fileId);
    if (!deleted) {
      res.status(404).json({ error: 'File not found.' });
      return;
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Unable to delete file.',
    });
  }
});

// ============================================================
// In-App Doubt Clarification Chatbot
// ============================================================

const HELP_KNOWLEDGE_BASE = `
Sales Agent — Built-in Help Guide Knowledge:
1. Onboarding (3 Steps):
   - Step 1: AI Configuration — Choose primary AI provider (Gemini, OpenAI, Anthropic, Groq, Mistral, OpenRouter), model, tone, CTA goal, follow-up count/gap days, and auto-failover chain.
   - Step 2: Business Agent — Enter your company website to analyze your offerings, target audience, pain points, objection handlers, email/WhatsApp templates, and suggested lead search queries.
   - Step 3: Tool & CRM Setup — Configure Gmail SMTP details, Meta WhatsApp Cloud API identifiers, Google Calendar/Meet duration, Lead Search defaults, and optional CRM Webhook.
2. Settings & Secrets:
   - Non-secret fields (SMTP host/port/user/sender name, WhatsApp Phone Number ID / Business Account ID / Display Name / template, CRM URL, AI model, daily limits, admin email/WhatsApp) are editable directly in Settings.
   - Private credentials (WHATSAPP_ACCESS_TOKEN, GMAIL_SMTP_APP_PASSWORD, GEMINI_API_KEY, OPENAI_API_KEY, ANTHROPIC_API_KEY, GROQ_API_KEY, MISTRAL_API_KEY, OPENROUTER_API_KEY, CRM_WEBHOOK_SECRET) stay on the server only (AI Studio top-right gear icon > Secrets, or local .env file on desktop .exe). Never paste secret tokens into chat.
   - WhatsApp token error ("Invalid OAuth access token - Cannot parse access token"): Replace WHATSAPP_ACCESS_TOKEN with a valid Meta Graph API or System User token (usually starts with EAA), with no quotes, no leading "Bearer ", and no extra spaces/newlines.
3. Lead Generation, Enrichment & Service Categorization:
   - Invalid lead rule: leads with NO website AND NO contact details (email, secondary email, phone, WhatsApp) are automatically excluded.
   - Website contact enrichment: if a lead has a website but lacks email, phone, WhatsApp, or socials, the agent scans the public homepage plus up to two contact/about pages to fill missing fields. Users can also click "Enrich from Website" on any Lead Details page.
   - No-website pitch rule: if a lead has NO website but HAS contact details, it is marked "Needs Website" and automatically pitched Website Development in campaigns and outreach drafts.
   - Service categorization: every valid lead is assigned a recommendedService matched to your Business Agent services (or Website Development), filterable in Lead Generation and editable in Lead Details.
   - Clicking any lead opens the nested Lead Details page with contact cards, social links, inline editor, 4-stage progression stepper, unique campaign builder, outreach/Meet shortcuts, admin summary, CRM sync, and timeline.
4. Daily Autonomous Agent (Autopilot):
   - Switch between Manual and Autonomous mode in Autopilot (default interval 30 mins).
   - Each daily cycle: (1) checks remaining daily limits & AI credits %, (2) collects new leads matching your suggested queries, (3) enriches missing website contacts & filters invalid leads, (4) assigns service categories or Website Development pitch, (5) drafts and dispatches unique Gmail + WhatsApp campaigns for new leads, (6) checks old leads past follow-up gap days and sends follow-ups inviting them to Google Meet, (7) sends meeting handoff summary to Admin Email & Admin WhatsApp once a lead moves to a Google Meet call.
   - Limits & AI Credits %: configurable inside Settings (daily AI credits, leads, emails, WhatsApp, meetings, webhooks). Counters reset automatically each new day.
5. Local Database, File Storage & Windows .exe Build:
   - Data is stored in the embedded PGlite database (PostgreSQL in Node/WASM) inside ./data/pglite in dev mode or AppData/SalesAgentData/pglite in the desktop .exe.
   - Files (brochures, proposals, CSV exports, pitch decks up to 5 MB) are stored on your local system storage inside ./data/files (or AppData/SalesAgentData/files on desktop) and managed in Documentation > Local Database & File Storage.
   - VS Code build commands:
     - Run dev: npm run dev
     - Build frontend + server bundle: npm run build:desktop
     - Test desktop window locally: npm run desktop:dev
     - Build Windows .exe installer + portable: npm run exe:win
     - Unpacked Windows folder test: npm run exe:win:dir
`;

interface AssistantAppContext {
  onboardingDone?: number;
  leadsCount?: number;
  autopilotMode?: string;
  aiCreditPercent?: number;
  smtpReady?: boolean;
  whatsappReady?: boolean;
  businessName?: string;
}

function buildContextSummaryLine(ctx?: AssistantAppContext): string {
  if (!ctx) return '';
  const parts: string[] = [];
  if (ctx.autopilotMode) parts.push(`Mode: ${ctx.autopilotMode}`);
  if (typeof ctx.leadsCount === 'number') parts.push(`Leads: ${ctx.leadsCount}`);
  if (typeof ctx.aiCreditPercent === 'number') {
    parts.push(`AI credits used: ${Math.round(ctx.aiCreditPercent)}%`);
  }
  if (typeof ctx.smtpReady === 'boolean') {
    parts.push(`Gmail SMTP: ${ctx.smtpReady ? 'ready' : 'needs setup'}`);
  }
  if (typeof ctx.whatsappReady === 'boolean') {
    parts.push(`WhatsApp: ${ctx.whatsappReady ? 'ready' : 'needs setup'}`);
  }
  return parts.length > 0 ? `\n\nYour current status: ${parts.join(' · ')}.` : '';
}

function matchInstantFaqReply(question: string, ctx?: AssistantAppContext): string | null {
  const q = question.toLowerCase().trim();
  const statusLine = buildContextSummaryLine(ctx);

  if (/whatsapp|token|cannot parse|oauth access token|phone number id/.test(q)) {
    return [
      'To fix WhatsApp Cloud API errors (like "Invalid OAuth access token - Cannot parse access token"):',
      '1. Copy a valid Meta Graph API or permanent System User token (usually starts with EAA...).',
      '2. Replace WHATSAPP_ACCESS_TOKEN in AI Studio top-right gear icon → Secrets (or in your desktop .env file). Do NOT add quotes, spaces, newlines, or "Bearer ".',
      '3. Confirm Phone Number ID in Settings contains digits only.',
      '4. Click Verify WhatsApp in Settings to confirm connection.',
    ].join('\n') + statusLine;
  }
  if (/exe|windows|build|vscode|vs code|electron|desktop|install/.test(q)) {
    return [
      'To edit the code in VS Code and build the Windows .exe:',
      '1. Open the project folder in VS Code and run: npm install',
      '2. Make your code enhancements and test with: npm run dev',
      '3. Test the desktop window with embedded PGlite: npm run desktop:dev',
      '4. Build the Windows .exe installer & portable file: npm run exe:win',
      '5. Find your output files inside the release/ folder.',
      'For a quick unpacked folder build, run: npm run exe:win:dir.',
    ].join('\n');
  }
  if (/pglite|database|storage|file|backup|folder|data/.test(q)) {
    return [
      'Sales Agent uses an embedded PGlite database (local PostgreSQL) plus your computer’s file system:',
      '- Dev / Web mode: ./data/pglite (database) and ./data/files (uploaded files).',
      '- Windows .exe mode: %APPDATA%\\Sales Agent\\SalesAgentData\\pglite and \\files.',
      'You can upload, download, and delete brochures, proposals, or CSV exports (up to 5 MB each) in the Documentation page under Local Database & File Storage.',
    ].join('\n');
  }
  if (/daily|autonomous|autopilot|schedule|follow.?up|how.*agent.*work|how.*work/.test(q)) {
    const modeNote = ctx?.autopilotMode
      ? `Your Autopilot is currently in ${ctx.autopilotMode} mode.`
      : 'Switch Autopilot to Autonomous mode to run this loop automatically.';
    return [
      `How the autonomous agent works daily (${modeNote}):`,
      '1. Daily Limit Check: Resets counters on a new day and checks caps for AI credits %, leads, Gmail emails, WhatsApp messages, meetings, and webhooks.',
      '2. Lead Discovery: Searches for fresh matching businesses using your Business Agent’s suggested queries.',
      '3. Invalid Filter & Enrichment: Drops leads with no website and no contact details. For leads with a website but missing info, scans the homepage plus up to 2 contact/about pages to fill emails, phones, WhatsApp, and socials.',
      '4. Service Categorization: Tags each lead with your best-matching service — or automatically pitches Website Development if they have contact details but no website.',
      '5. Unique Campaigns: Writes and sends tailored Gmail + WhatsApp intro messages for new leads (when SMTP/WhatsApp credentials are ready).',
      '6. Old Lead Follow-Ups: Checks earlier leads past your follow-up gap days and sends follow-ups in Gmail and WhatsApp inviting them to Google Meet.',
      '7. Meeting Summary: Once a lead books a Google Meet call, emails and WhatsApps a handoff summary to your configured Admin Email and Admin WhatsApp number.',
    ].join('\n') + statusLine;
  }
  if (/lead|website|enrich|invalid|category|service|pitch/.test(q)) {
    return [
      'Lead qualification & enrichment rules:',
      '- No website + No contact details → Automatically excluded as an invalid lead.',
      '- Has website + Missing contacts → Scans the homepage and up to 2 contact/about pages to fill emails, phones, WhatsApp, and socials. You can also click "Enrich from Website" inside Lead Details.',
      '- No website + Has contact details → Marked "Needs Website" and automatically pitched Website Development.',
      '- Click any lead row to open its full Lead Details page with socials, inline editing, progression steps, campaign drafting, and meeting booking.',
    ].join('\n') + statusLine;
  }
  if (/credit|limit|quota|smtp|gmail|email|percentage/.test(q)) {
    return [
      'Daily limits, AI credits %, & Gmail SMTP setup:',
      '- Set daily caps for AI credits, leads, emails, WhatsApp, meetings, and webhooks inside Settings. The app shows your exact AI credits used % and pauses automated actions once a cap is reached.',
      '- For Gmail SMTP, save host (smtp.gmail.com), port (465), and sender email in Settings, and add your 16-character Google App Password as GMAIL_SMTP_APP_PASSWORD in AI Studio Secrets (or your desktop .env file).',
    ].join('\n') + statusLine;
  }
  if (/onboard|start|setup|begin|guide|help|how to use|hello|hi\b/.test(q)) {
    return [
      'Quick guide to using Sales Agent:',
      '1. Complete Onboarding: AI Configuration → Business Agent → Tool & CRM Setup.',
      '2. Configure daily tool limits, admin email/WhatsApp, and tool IDs in Settings.',
      '3. Generate and review enriched leads in Lead Generation (click any lead for its full profile and next steps).',
      '4. Switch Autopilot to Autonomous mode to run lead collection, unique campaigns, and follow-ups automatically.',
      '5. Open Documentation in the sidebar for the daily workflow, local PGlite file manager, and Windows .exe build commands.',
    ].join('\n') + statusLine;
  }
  return null;
}

function buildLocalFaqReply(question: string, ctx?: AssistantAppContext): string {
  return (
    matchInstantFaqReply(question, ctx) ||
    [
      'Here is a quick guide to using Sales Agent:',
      '1. Complete Onboarding: AI Configuration → Business Agent → Tool & CRM Setup.',
      '2. Set daily tool limits, admin email/WhatsApp, and non-secret tool IDs in Settings.',
      '3. Collect & review enriched leads in Lead Generation (click any lead for its full profile and next steps).',
      '4. Switch Autopilot to Autonomous mode to run lead collection, unique campaigns, and follow-ups automatically.',
      '5. Open Documentation in the sidebar to inspect the daily workflow, manage local PGlite files, or copy Windows .exe build commands.',
      'Ask me about WhatsApp setup, daily Autopilot, lead enrichment, AI credits, PGlite storage, or building the .exe!',
    ].join('\n')
  );
}

app.get('/api/assistant/messages', requireGoogleAuth, async (req: AuthenticatedRequest, res) => {
  const userKey = req.authUser?.sub;
  if (!userKey) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  try {
    const messages = await listAssistantMessages(userKey);
    res.json({ messages });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Unable to load assistant chat history.',
    });
  }
});

app.delete('/api/assistant/messages', requireGoogleAuth, async (req: AuthenticatedRequest, res) => {
  const userKey = req.authUser?.sub;
  if (!userKey) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  try {
    await clearAssistantMessages(userKey);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Unable to clear assistant chat history.',
    });
  }
});

const assistantChatSchema = z.object({
  question: z.string().min(1).max(1200),
  activeView: z.string().max(60).optional(),
  appContext: z
    .object({
      onboardingDone: z.number().int().min(0).max(3).optional(),
      leadsCount: z.number().int().min(0).optional(),
      autopilotMode: z.string().max(20).optional(),
      aiCreditPercent: z.number().min(0).max(1000).optional(),
      smtpReady: z.boolean().optional(),
      whatsappReady: z.boolean().optional(),
      businessName: z.string().max(120).optional(),
    })
    .optional(),
  history: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        content: z.string().max(1500),
      })
    )
    .max(10)
    .optional(),
  ...aiRoutingFields,
});

app.post('/api/assistant/chat', requireGoogleAuth, async (req: AuthenticatedRequest, res) => {
  const userKey = req.authUser?.sub;
  if (!userKey) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const parsed = assistantChatSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please enter a valid question.' });
    return;
  }

  const { question, activeView, appContext, history = [] } = parsed.data;
  const fallbackNow = new Date().toISOString();

  // Answer core product/setup/workflow questions instantaneously with live workspace context
  const instantAnswer = matchInstantFaqReply(question, appContext);
  let answer = '';
  let sourceLabel = 'Instant guide';

  if (instantAnswer) {
    answer = instantAnswer;
  } else {
    const contextLines = [
      activeView ? `Current page: ${activeView}` : '',
      appContext?.businessName ? `Business profile: ${appContext.businessName}` : '',
      typeof appContext?.onboardingDone === 'number'
        ? `Onboarding steps completed: ${appContext.onboardingDone}/3`
        : '',
      typeof appContext?.leadsCount === 'number' ? `Saved leads: ${appContext.leadsCount}` : '',
      appContext?.autopilotMode ? `Autopilot mode: ${appContext.autopilotMode}` : '',
      typeof appContext?.aiCreditPercent === 'number'
        ? `Daily AI credits used: ${Math.round(appContext.aiCreditPercent)}%`
        : '',
      typeof appContext?.smtpReady === 'boolean'
        ? `Gmail SMTP configured: ${appContext.smtpReady ? 'yes' : 'no'}`
        : '',
      typeof appContext?.whatsappReady === 'boolean'
        ? `WhatsApp API configured: ${appContext.whatsappReady ? 'yes' : 'no'}`
        : '',
    ]
      .filter(Boolean)
      .join('\n');

    const recentTranscript = history
      .slice(-6)
      .map((m) => `${m.role === 'user' ? 'User' : 'Guide'}: ${m.content}`)
      .join('\n');

    const userPrompt = [
      contextLines ? `Live workspace context:\n${contextLines}` : '',
      recentTranscript ? `Recent conversation:\n${recentTranscript}` : '',
      `User question: ${question}`,
      'Answer clearly and concisely in plain English with short numbered steps when helpful. Never ask the user to paste secret tokens or passwords in chat.',
    ]
      .filter(Boolean)
      .join('\n\n');

    const candidates = buildProviderChain(
      parsed.data.provider,
      parsed.data.model,
      parsed.data.autoFailover,
      parsed.data.fallbackChain
    );

    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeoutPromise = new Promise<never>((_, reject) => {
        timeoutHandle = setTimeout(() => reject(new Error('assistant_timeout')), 5500);
      });
      const aiTask = runWithAiFailover(candidates, {
        systemInstruction: `You are the in-app Help & Guidance assistant inside the Sales Agent software. Help users understand features, troubleshoot setup, configure daily autonomous campaigns, and build the desktop .exe in VS Code.\n${HELP_KNOWLEDGE_BASE}`,
        userPrompt,
        thinkingLevel: 'minimal',
      });
      // Prevent late rejection from causing an unhandledRejection if timeout fires first
      aiTask.catch(() => {});

      const { response, servedBy } = await Promise.race([aiTask, timeoutPromise]);
      if (response.text?.trim()) {
        answer = response.text.trim().slice(0, 3500);
        sourceLabel = `${servedBy.provider} · ${servedBy.model}`;
      } else {
        answer = buildLocalFaqReply(question, appContext);
        sourceLabel = 'Built-in guide';
      }
    } catch {
      answer = buildLocalFaqReply(question, appContext);
      sourceLabel = 'Built-in guide';
    } finally {
      if (timeoutHandle) clearTimeout(timeoutHandle);
    }
  }

  // Persist both messages concurrently without blocking the reply on any storage error
  const [userRecord, assistantRecord] = await Promise.all([
    appendAssistantMessage(userKey, 'user', question).catch(() => ({
      id: crypto.randomUUID(),
      role: 'user' as const,
      content: question,
      createdAt: fallbackNow,
    })),
    appendAssistantMessage(userKey, 'assistant', answer, sourceLabel).catch(() => ({
      id: crypto.randomUUID(),
      role: 'assistant' as const,
      content: answer,
      sourceLabel,
      createdAt: new Date().toISOString(),
    })),
  ]);

  res.json({
    userMessage: userRecord,
    reply: assistantRecord,
  });
});

async function startServer() {
  // Initialize embedded PGlite database and local file directories on startup
  await getLocalDb().catch((err) => {
    console.warn('PGlite initialization warning:', err instanceof Error ? err.message : err);
  });

  if (isProduction) {
    const candidates = [
      process.env.SALES_AGENT_DIST_DIR ? path.resolve(process.env.SALES_AGENT_DIST_DIR) : '',
      path.resolve(__dirname, '..', 'dist'),
      path.resolve(__dirname, 'dist'),
      path.resolve(process.cwd(), 'dist'),
    ].filter(Boolean);
    const staticDir = candidates.find((dir) => fs.existsSync(path.join(dir, 'index.html'))) || '';
    if (staticDir) {
      app.use(express.static(staticDir));
      app.get('*', (req, res, next) => {
        if (req.path.startsWith('/api/')) {
          next();
          return;
        }
        res.sendFile(path.join(staticDir, 'index.html'));
      });
    }
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const host = process.env.SALES_AGENT_BIND_HOST || '0.0.0.0';
  app.listen(PORT, host, () => {
    console.log(`Sales Agent server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
