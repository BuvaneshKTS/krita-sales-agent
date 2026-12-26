import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';

const BASE_DATA_DIR = process.env.SALES_AGENT_DATA_DIR
  ? path.resolve(process.env.SALES_AGENT_DATA_DIR)
  : path.resolve(process.cwd(), 'data');

export const PGLITE_DIR = path.join(BASE_DATA_DIR, 'pglite');
export const FILES_DIR = path.join(BASE_DATA_DIR, 'files');

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB per file

const ALLOWED_EXTENSIONS = new Set([
  '.pdf',
  '.csv',
  '.txt',
  '.md',
  '.json',
  '.doc',
  '.docx',
  '.xls',
  '.xlsx',
  '.ppt',
  '.pptx',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
]);

let dbInstance: PGlite | null = null;
let dbInitPromise: Promise<PGlite> | null = null;

function ensureDirs(): void {
  fs.mkdirSync(PGLITE_DIR, { recursive: true });
  fs.mkdirSync(FILES_DIR, { recursive: true });
}

export async function getLocalDb(): Promise<PGlite> {
  if (dbInstance) return dbInstance;
  if (dbInitPromise) return dbInitPromise;

  dbInitPromise = (async () => {
    ensureDirs();
    const db = new PGlite(PGLITE_DIR);
    await db.waitReady;

    await db.exec(`
      CREATE TABLE IF NOT EXISTS workspaces (
        user_key TEXT PRIMARY KEY,
        state_json JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS stored_files (
        id TEXT PRIMARY KEY,
        user_key TEXT NOT NULL,
        original_name TEXT NOT NULL,
        stored_name TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        category TEXT NOT NULL DEFAULT 'general',
        lead_id TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS idx_stored_files_user
        ON stored_files (user_key, created_at DESC);

      CREATE TABLE IF NOT EXISTS assistant_messages (
        id TEXT PRIMARY KEY,
        user_key TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        source_label TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS idx_assistant_messages_user
        ON assistant_messages (user_key, created_at ASC);

      CREATE TABLE IF NOT EXISTS inbound_messages (
        id TEXT PRIMARY KEY,
        external_id TEXT UNIQUE,
        channel TEXT NOT NULL,
        sender TEXT NOT NULL,
        subject TEXT,
        body TEXT NOT NULL,
        received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        processed BOOLEAN NOT NULL DEFAULT FALSE
      );

      CREATE INDEX IF NOT EXISTS idx_inbound_messages_received
        ON inbound_messages (received_at DESC);
    `);

    dbInstance = db;
    return db;
  })();

  try {
    return await dbInitPromise;
  } catch (err) {
    dbInitPromise = null;
    throw err;
  }
}

export function sanitizeDisplayFileName(raw: string): string {
  const base = path.basename(raw || 'file.txt').replace(/[\r\n\t<>:"/\\|?*\x00-\x1f]/g, '_').trim();
  const safe = base.slice(0, 140) || 'file.txt';
  return safe;
}

export function isAllowedFileExtension(fileName: string): boolean {
  const ext = path.extname(fileName).toLowerCase();
  return ALLOWED_EXTENSIONS.has(ext);
}

export function resolveSafeFilePath(storedName: string): string | null {
  const base = path.basename(storedName);
  if (!base || base !== storedName || base.includes('..')) return null;
  const resolved = path.resolve(FILES_DIR, base);
  const rootPrefix = FILES_DIR.endsWith(path.sep) ? FILES_DIR : `${FILES_DIR}${path.sep}`;
  if (!resolved.startsWith(rootPrefix)) return null;
  return resolved;
}

export interface StoredFileMeta {
  id: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  category: string;
  leadId: string | null;
  createdAt: string;
}

export async function loadWorkspaceFromDb(
  userKey: string
): Promise<{ state: Record<string, unknown> | null; updatedAt: string | null }> {
  const db = await getLocalDb();
  const result = await db.query<{
    state_json: Record<string, unknown>;
    updated_at: string | Date;
  }>('SELECT state_json, updated_at FROM workspaces WHERE user_key = $1 LIMIT 1', [userKey]);

  const row = result.rows[0];
  if (!row) return { state: null, updatedAt: null };
  return {
    state: row.state_json,
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at),
  };
}

export async function saveWorkspaceToDb(
  userKey: string,
  state: Record<string, unknown>
): Promise<{ updatedAt: string }> {
  const db = await getLocalDb();
  const result = await db.query<{ updated_at: string | Date }>(
    `INSERT INTO workspaces (user_key, state_json, updated_at)
     VALUES ($1, $2::jsonb, NOW())
     ON CONFLICT (user_key)
     DO UPDATE SET state_json = EXCLUDED.state_json, updated_at = NOW()
     RETURNING updated_at`,
    [userKey, JSON.stringify(state)]
  );
  const ts = result.rows[0]?.updated_at;
  return {
    updatedAt: ts instanceof Date ? ts.toISOString() : ts ? String(ts) : new Date().toISOString(),
  };
}

export async function getStorageSummary(userKey: string) {
  const db = await getLocalDb();
  const fileStats = await db.query<{ count: string; total_bytes: string }>(
    'SELECT COUNT(*)::text AS count, COALESCE(SUM(size_bytes), 0)::text AS total_bytes FROM stored_files WHERE user_key = $1',
    [userKey]
  );
  const wsStats = await db.query<{ size_bytes: string; updated_at: string | Date }>(
    'SELECT OCTET_LENGTH(state_json::text)::text AS size_bytes, updated_at FROM workspaces WHERE user_key = $1 LIMIT 1',
    [userKey]
  );

  const row = fileStats.rows[0];
  const wsRow = wsStats.rows[0];

  return {
    engine: 'pglite' as const,
    dbReady: true,
    desktopMode: process.env.SALES_AGENT_DESKTOP === '1',
    dataFolderLabel: process.env.SALES_AGENT_DESKTOP === '1' ? 'AppData/SalesAgentData' : './data',
    workspaceBytes: Number(wsRow?.size_bytes || 0),
    workspaceUpdatedAt: wsRow?.updated_at
      ? wsRow.updated_at instanceof Date
        ? wsRow.updated_at.toISOString()
        : String(wsRow.updated_at)
      : null,
    fileCount: Number(row?.count || 0),
    totalFileBytes: Number(row?.total_bytes || 0),
    maxFileSizeBytes: MAX_UPLOAD_BYTES,
  };
}

export async function listStoredFiles(
  userKey: string,
  leadId?: string
): Promise<StoredFileMeta[]> {
  const db = await getLocalDb();
  const result = leadId
    ? await db.query<{
        id: string;
        original_name: string;
        mime_type: string;
        size_bytes: number;
        category: string;
        lead_id: string | null;
        created_at: string | Date;
      }>(
        `SELECT id, original_name, mime_type, size_bytes, category, lead_id, created_at
         FROM stored_files WHERE user_key = $1 AND lead_id = $2
         ORDER BY created_at DESC LIMIT 100`,
        [userKey, leadId]
      )
    : await db.query<{
        id: string;
        original_name: string;
        mime_type: string;
        size_bytes: number;
        category: string;
        lead_id: string | null;
        created_at: string | Date;
      }>(
        `SELECT id, original_name, mime_type, size_bytes, category, lead_id, created_at
         FROM stored_files WHERE user_key = $1
         ORDER BY created_at DESC LIMIT 100`,
        [userKey]
      );

  return result.rows.map((r) => ({
    id: r.id,
    originalName: r.original_name,
    mimeType: r.mime_type,
    sizeBytes: r.size_bytes,
    category: r.category,
    leadId: r.lead_id,
    createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
  }));
}

export async function saveStoredFile(params: {
  userKey: string;
  originalName: string;
  mimeType: string;
  category: string;
  leadId?: string | null;
  buffer: Buffer;
}): Promise<StoredFileMeta> {
  ensureDirs();
  const safeOriginal = sanitizeDisplayFileName(params.originalName);
  if (!isAllowedFileExtension(safeOriginal)) {
    throw new Error(
      'Unsupported file type. Allowed: pdf, csv, txt, md, json, doc, docx, xls, xlsx, ppt, pptx, png, jpg, jpeg, webp.'
    );
  }
  if (params.buffer.length === 0) {
    throw new Error('File is empty.');
  }
  if (params.buffer.length > MAX_UPLOAD_BYTES) {
    throw new Error('File exceeds the 5 MB limit.');
  }

  const id = crypto.randomUUID();
  const ext = path.extname(safeOriginal).toLowerCase();
  const storedName = `${id}${ext}`;
  const fullPath = resolveSafeFilePath(storedName);
  if (!fullPath) {
    throw new Error('Invalid destination file path.');
  }

  await fs.promises.writeFile(fullPath, params.buffer);

  try {
    const db = await getLocalDb();
    const res = await db.query<{ created_at: string | Date }>(
      `INSERT INTO stored_files (id, user_key, original_name, stored_name, mime_type, size_bytes, category, lead_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING created_at`,
      [
        id,
        params.userKey,
        safeOriginal,
        storedName,
        (params.mimeType || 'application/octet-stream').slice(0, 120),
        params.buffer.length,
        (params.category || 'general').slice(0, 40),
        params.leadId ? params.leadId.slice(0, 100) : null,
      ]
    );
    const createdAt = res.rows[0]?.created_at;
    return {
      id,
      originalName: safeOriginal,
      mimeType: (params.mimeType || 'application/octet-stream').slice(0, 120),
      sizeBytes: params.buffer.length,
      category: (params.category || 'general').slice(0, 40),
      leadId: params.leadId || null,
      createdAt:
        createdAt instanceof Date
          ? createdAt.toISOString()
          : createdAt
          ? String(createdAt)
          : new Date().toISOString(),
    };
  } catch (err) {
    await fs.promises.unlink(fullPath).catch(() => {});
    throw err;
  }
}

export async function getStoredFileForDownload(
  userKey: string,
  fileId: string
): Promise<{ fullPath: string; originalName: string; mimeType: string } | null> {
  const db = await getLocalDb();
  const res = await db.query<{
    original_name: string;
    stored_name: string;
    mime_type: string;
  }>(
    `SELECT original_name, stored_name, mime_type
     FROM stored_files WHERE id = $1 AND user_key = $2 LIMIT 1`,
    [fileId, userKey]
  );
  const row = res.rows[0];
  if (!row) return null;
  const fullPath = resolveSafeFilePath(row.stored_name);
  if (!fullPath || !fs.existsSync(fullPath)) return null;
  return {
    fullPath,
    originalName: sanitizeDisplayFileName(row.original_name),
    mimeType: row.mime_type || 'application/octet-stream',
  };
}

export async function deleteStoredFile(userKey: string, fileId: string): Promise<boolean> {
  const db = await getLocalDb();
  const res = await db.query<{ stored_name: string }>(
    `DELETE FROM stored_files WHERE id = $1 AND user_key = $2 RETURNING stored_name`,
    [fileId, userKey]
  );
  const row = res.rows[0];
  if (!row) return false;
  const fullPath = resolveSafeFilePath(row.stored_name);
  if (fullPath && fs.existsSync(fullPath)) {
    await fs.promises.unlink(fullPath).catch(() => {});
  }
  return true;
}

export interface AssistantMessageRecord {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  sourceLabel?: string;
  createdAt: string;
}

export async function listAssistantMessages(userKey: string): Promise<AssistantMessageRecord[]> {
  const db = await getLocalDb();
  const res = await db.query<{
    id: string;
    role: string;
    content: string;
    source_label: string | null;
    created_at: string | Date;
  }>(
    `SELECT id, role, content, source_label, created_at
     FROM assistant_messages WHERE user_key = $1
     ORDER BY created_at ASC LIMIT 60`,
    [userKey]
  );
  return res.rows.map((r) => ({
    id: r.id,
    role: r.role === 'user' ? 'user' : 'assistant',
    content: r.content,
    sourceLabel: r.source_label || undefined,
    createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
  }));
}

export async function appendAssistantMessage(
  userKey: string,
  role: 'user' | 'assistant',
  content: string,
  sourceLabel?: string
): Promise<AssistantMessageRecord> {
  const db = await getLocalDb();
  const id = crypto.randomUUID();
  const res = await db.query<{ created_at: string | Date }>(
    `INSERT INTO assistant_messages (id, user_key, role, content, source_label)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING created_at`,
    [id, userKey, role, content.slice(0, 6000), sourceLabel ? sourceLabel.slice(0, 80) : null]
  );
  const createdAt = res.rows[0]?.created_at;
  return {
    id,
    role,
    content: content.slice(0, 6000),
    sourceLabel,
    createdAt:
      createdAt instanceof Date
        ? createdAt.toISOString()
        : createdAt
        ? String(createdAt)
        : new Date().toISOString(),
  };
}

export async function clearAssistantMessages(userKey: string): Promise<void> {
  const db = await getLocalDb();
  await db.query('DELETE FROM assistant_messages WHERE user_key = $1', [userKey]);
}

export interface InboundMessageRecord {
  id: string;
  externalId: string | null;
  channel: 'email' | 'whatsapp';
  sender: string;
  subject: string | null;
  body: string;
  receivedAt: string;
  processed: boolean;
}

export async function storeInboundMessage(params: {
  externalId?: string | null;
  channel: 'email' | 'whatsapp';
  sender: string;
  subject?: string | null;
  body: string;
  receivedAt?: string;
}): Promise<boolean> {
  const db = await getLocalDb();
  const id = crypto.randomUUID();
  const extId = params.externalId ? params.externalId.slice(0, 180) : null;
  const result = await db.query<{ id: string }>(
    `INSERT INTO inbound_messages (id, external_id, channel, sender, subject, body, received_at)
     VALUES ($1, $2, $3, $4, $5, $6, COALESCE($7::timestamptz, NOW()))
     ON CONFLICT (external_id) DO NOTHING
     RETURNING id`,
    [
      id,
      extId,
      params.channel,
      params.sender.slice(0, 180),
      params.subject ? params.subject.slice(0, 240) : null,
      params.body.slice(0, 5000),
      params.receivedAt || null,
    ]
  );
  return result.rows.length > 0;
}

export async function listUnprocessedInboundMessages(
  channel?: 'email' | 'whatsapp'
): Promise<InboundMessageRecord[]> {
  const db = await getLocalDb();
  const res = channel
    ? await db.query<{
        id: string;
        external_id: string | null;
        channel: string;
        sender: string;
        subject: string | null;
        body: string;
        received_at: string | Date;
        processed: boolean;
      }>(
        `SELECT id, external_id, channel, sender, subject, body, received_at, processed
         FROM inbound_messages
         WHERE processed = FALSE AND channel = $1
         ORDER BY received_at ASC LIMIT 50`,
        [channel]
      )
    : await db.query<{
        id: string;
        external_id: string | null;
        channel: string;
        sender: string;
        subject: string | null;
        body: string;
        received_at: string | Date;
        processed: boolean;
      }>(
        `SELECT id, external_id, channel, sender, subject, body, received_at, processed
         FROM inbound_messages
         WHERE processed = FALSE
         ORDER BY received_at ASC LIMIT 50`
      );

  return res.rows.map((r) => ({
    id: r.id,
    externalId: r.external_id,
    channel: r.channel === 'email' ? 'email' : 'whatsapp',
    sender: r.sender,
    subject: r.subject,
    body: r.body,
    receivedAt: r.received_at instanceof Date ? r.received_at.toISOString() : String(r.received_at),
    processed: Boolean(r.processed),
  }));
}

export async function markInboundMessagesProcessed(ids: string[]): Promise<void> {
  if (!ids.length) return;
  const db = await getLocalDb();
  await db.query(`UPDATE inbound_messages SET processed = TRUE WHERE id = ANY($1::text[])`, [ids]);
}
