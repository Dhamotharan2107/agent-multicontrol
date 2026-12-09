// Cross-CLI handover, Kilo half: turn an opencode-family conversation into a
// Kilo session instead of handing the new agent a path to read.
//
// Kilo is an opencode fork and `kilo import <file>` accepts opencode's export
// JSON (`{info, messages:[{info, parts}]}`). For a source that already lives in
// an opencode or Kilo SQLite database, that means a REAL transfer: the new Kilo
// agent starts on `kilo --session <id>` with the earlier turns in its own store,
// not a prompt that says "go read this file".
//
// Two hard rules:
//  1. Every import gets fresh session/message/part ids. Kilo's message ids are
//     global primary keys, so importing the same source twice must not collide
//     with (or overwrite) the first transfer.
//  2. Tool and reasoning parts are dropped. They are not needed to continue the
//     conversation, and keeping them means trusting Kilo's importer with parts
//     written by a different harness/version. Text parts are the shared subset.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { findTrace } from './share.js';

const execFileAsync = promisify(execFile);

let DatabaseSync = null;
try { ({ DatabaseSync } = await import('node:sqlite')); } catch { /* older node: no import */ }

const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/** Kilo ids: ses_/msg_/prt_ + 26 base62 characters, like the CLI mints them. */
export function kiloId(prefix) {
  const bytes = crypto.randomBytes(26);
  let out = '';
  for (const byte of bytes) out += ALPHABET[byte % ALPHABET.length];
  return `${prefix}${out}`;
}

const parseJson = (value) => {
  if (value && typeof value === 'object') return value;
  try { return JSON.parse(String(value ?? '')); } catch { return null; }
};

const finite = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);

function openDb(file) {
  if (!DatabaseSync) throw Object.assign(new Error('node:sqlite is unavailable'), { code: 'unsupported' });
  return new DatabaseSync(file, { readOnly: true });
}

const hasTable = (db, name) => {
  try { return !!db.prepare("select 1 from sqlite_master where type = 'table' and name = ?").get(name); }
  catch { return false; }
};

function modelOf(obj, fallback) {
  const model = parseJson(obj) || {};
  return {
    providerID: model.providerID || model.provider || fallback.providerID,
    modelID: model.modelID || model.id || model.model || fallback.modelID,
  };
}

/** One conversation, read from an opencode v1/v2 or Kilo (v1) database. */
function readConversation(db, sessionId) {
  let row = null;
  let schema = 'v1';
  if (hasTable(db, 'session_v2')) {
    row = db.prepare(`select id, slug, project_id, directory, path, title, version, agent, model,
      cost, tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write,
      time_created, time_updated from session_v2 where id = ?`).get(sessionId);
    if (row) schema = 'v2';
  }
  if (!row) {
    row = db.prepare(`select id, slug, project_id, directory, path, title, version, agent, model,
      cost, tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write,
      time_created, time_updated from session where id = ?`).get(sessionId);
    schema = 'v1';
  }
  if (!row) return null;

  const messages = [];
  const partsByMessage = new Map();
  if (schema === 'v2') {
    const rows = db.prepare('select id, type, time_created, data from session_message where session_id = ? order by seq, time_created, id').all(sessionId);
    for (const m of rows) {
      if (m.type !== 'user' && m.type !== 'assistant') continue;
      messages.push({ id: m.id, role: m.type, created: finite(m.time_created), data: parseJson(m.data) || {} });
    }
    const parts = db.prepare('select message_id, ordinal, type, time_created, data from session_part where session_id = ? order by message_id, ordinal').all(sessionId);
    for (const part of parts) {
      const data = parseJson(part.data) || {};
      const list = partsByMessage.get(part.message_id) || [];
      list.push({ id: null, type: part.type, text: typeof data.text === 'string' ? data.text : '', created: finite(part.time_created) });
      partsByMessage.set(part.message_id, list);
    }
  } else {
    const rows = db.prepare('select id, time_created, data from message where session_id = ? order by time_created, id').all(sessionId);
    for (const m of rows) {
      const data = parseJson(m.data) || {};
      if (data.role !== 'user' && data.role !== 'assistant') continue;
      messages.push({ id: m.id, role: data.role, created: finite(m.time_created), data });
    }
    const parts = db.prepare('select id, message_id, time_created, data from part where session_id = ? order by time_created, id').all(sessionId);
    for (const part of parts) {
      const data = parseJson(part.data) || {};
      const list = partsByMessage.get(part.message_id) || [];
      list.push({ id: part.id, type: data.type, text: typeof data.text === 'string' ? data.text : '', created: finite(part.time_created) });
      partsByMessage.set(part.message_id, list);
    }
  }

  return {
    session: {
      id: row.id,
      slug: row.slug,
      directory: row.directory || '',
      path: row.path || '',
      title: row.title || '',
      version: row.version || '',
      agent: row.agent || '',
      model: row.model,
      cost: finite(row.cost),
      tokens: {
        input: finite(row.tokens_input), output: finite(row.tokens_output),
        reasoning: finite(row.tokens_reasoning), cacheRead: finite(row.tokens_cache_read),
        cacheWrite: finite(row.tokens_cache_write),
      },
      created: finite(row.time_created),
      updated: finite(row.time_updated),
    },
    messages: messages.map((message) => ({
      ...message,
      texts: (partsByMessage.get(message.id) || [])
        .filter((part) => part.type === 'text' && String(part.text || '').trim())
        .map((part) => String(part.text)),
    })),
  };
}

/**
 * Build Kilo's import JSON for a conversation read out of `dbFile`. Exported
 * for tests: the mapping is the part that can be wrong without a network or a
 * kilo binary present.
 */
export function buildKiloExport(conversation) {
  const { session, messages } = conversation;
  const idMap = new Map();
  for (const message of messages) idMap.set(message.id, kiloId('msg_'));
  const sessionId = kiloId('ses_');
  const fallbackModel = modelOf(session.model, { providerID: 'kilo', modelID: 'kilo-auto/free' });
  const agent = session.agent || 'build';

  const out = [];
  let previous = null;
  for (const message of messages) {
    const data = message.data || {};
    const texts = message.texts || [];
    if (!texts.length) continue;
    const newId = idMap.get(message.id);

    if (message.role === 'user') {
      const model = modelOf(data.model, fallbackModel);
      out.push({
        info: {
          id: newId,
          sessionID: sessionId,
          role: 'user',
          time: { created: finite(data.time && data.time.created) || message.created },
          agent: data.agent || agent,
          model: { providerID: model.providerID, modelID: model.modelID },
        },
        parts: texts.map((text) => ({
          id: kiloId('prt_'), sessionID: sessionId, messageID: newId, type: 'text',
          text, time: { start: message.created },
        })),
      });
      previous = newId;
      continue;
    }

    const model = modelOf(data.model, fallbackModel);
    const time = data.time || {};
    const tokens = data.tokens || {};
    const cache = tokens.cache || {};
    const originalParent = data.parentID ? idMap.get(data.parentID) : null;
    const parentId = originalParent || previous || newId;
    out.push({
      info: {
        id: newId,
        sessionID: sessionId,
        role: 'assistant',
        time: { created: finite(time.created) || message.created, completed: finite(time.completed) || finite(time.created) || message.created },
        parentID: parentId,
        modelID: data.modelID || model.modelID,
        providerID: data.providerID || model.providerID,
        mode: data.mode || data.agent || agent,
        agent: data.agent || agent,
        path: data.path && typeof data.path === 'object'
          ? { cwd: String(data.path.cwd || session.directory || '/'), root: String(data.path.root || '/') }
          : { cwd: session.directory || '/', root: '/' },
        cost: finite(data.cost),
        tokens: {
          total: finite(tokens.total) || finite(tokens.input) + finite(tokens.output) + finite(tokens.reasoning) + finite(cache.read),
          input: finite(tokens.input),
          output: finite(tokens.output),
          reasoning: finite(tokens.reasoning),
          cache: { read: finite(cache.read), write: finite(cache.write) },
        },
        finish: data.finish || 'stop',
      },
      parts: texts.map((text) => ({
        id: kiloId('prt_'), sessionID: sessionId, messageID: newId, type: 'text',
        text, time: { start: finite(time.created) || message.created },
      })),
    });
    previous = newId;
  }

  return {
    info: {
      id: sessionId,
      slug: session.slug || 'imported-session',
      projectID: 'global',
      directory: session.directory || '/',
      path: session.path || '',
      title: session.title || 'Imported conversation',
      version: session.version || '1.0.0',
      cost: session.cost,
      tokens: {
        input: session.tokens.input, output: session.tokens.output,
        reasoning: session.tokens.reasoning,
        cache: { read: session.tokens.cacheRead, write: session.tokens.cacheWrite },
      },
      time: { created: session.created, updated: session.updated || session.created },
    },
    messages: out,
  };
}

/**
 * Resolve a source session to a Kilo import object. Returns null when the
 * conversation does not live in an opencode-family database (the caller then
 * falls back to handing the new agent the trace path).
 */
export async function exportForKilo(source, allSessions = []) {
  if (!source || !['opencode', 'kilo'].includes(source.cli) || !DatabaseSync) return null;
  const hit = await findTrace(source, allSessions).catch(() => null);
  if (!hit?.src || !hit.sessionId || !/\.db$/i.test(hit.src) || !fs.existsSync(hit.src)) return null;
  let db;
  try { db = openDb(hit.src); } catch { return null; }
  try {
    const conversation = readConversation(db, hit.sessionId);
    if (!conversation || !conversation.messages.length) return null;
    const exported = buildKiloExport(conversation);
    return exported.messages.length ? exported : null;
  } finally {
    try { db.close(); } catch { /* already closed */ }
  }
}

/** Where `kilo` is, without assuming the server's PATH matches the login shell. */
export function kiloBinary() {
  const explicit = process.env.KILO_BIN;
  if (explicit && fs.existsSync(explicit)) return explicit;
  for (const dir of String(process.env.PATH || '').split(':')) {
    if (!dir) continue;
    const candidate = path.join(dir, 'kilo');
    if (fs.existsSync(candidate)) return candidate;
  }
  const home = process.env.HOME || '';
  for (const candidate of [path.join(home, '.kilo', 'bin', 'kilo'), '/usr/local/bin/kilo', '/usr/bin/kilo']) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return 'kilo';
}

/**
 * Import the export into Kilo and return the imported session id. The child
 * runs with the TARGET workspace as its cwd: Kilo records that as the session's
 * directory, which is how the new pane and the imported conversation agree on
 * where the agent lives.
 */
export async function importKiloExport(exported, cwd, { binary } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'am-handover-'));
  const file = path.join(dir, 'session.json');
  try {
    fs.writeFileSync(file, JSON.stringify(exported), { mode: 0o600 });
    const { stdout } = await execFileAsync(
      binary || kiloBinary(),
      ['import', file, '--pure'],
      { cwd, encoding: 'utf8', timeout: 120_000, maxBuffer: 8 << 20, env: process.env },
    );
    const match = /Imported session:\s*(\S+)/.exec(String(stdout || ''));
    return match ? match[1] : exported.info.id;
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* temp dir */ }
  }
}
