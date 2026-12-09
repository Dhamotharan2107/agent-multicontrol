// Kilo CLI forked opencode and keeps its transcript in its own v1-schema
// SQLite database (~/.local/share/kilo/kilo.db). The reader must locate that
// database and normalize its messages like opencode's, or the Trace pane shows
// a shape but no conversation.
//
// Run with:  node test/kilo-reader.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'kilo-reader-'));
process.env.DATA_DIR = path.join(TMP, 'data');
process.env.XDG_DATA_HOME = path.join(TMP, 'xdg');
fs.mkdirSync(process.env.DATA_DIR, { recursive: true });
fs.mkdirSync(path.join(process.env.XDG_DATA_HOME, 'kilo'), { recursive: true });

const { readTrace } = await import('../src/traces.js');
const store = await import('../src/sessions.js');

const workdir = path.join(process.env.DATA_DIR, 'workspaces', 'kilo-proj');
fs.mkdirSync(workdir, { recursive: true });
fs.writeFileSync(path.join(process.env.DATA_DIR, 'sessions.json'), JSON.stringify([{
  id: 'kilo-test', name: 'kilo-test', cli: 'kilo', path: 'kilo-proj',
  sessionUuid: '11111111-2222-3333-4444-555555555555', createdAt: new Date().toISOString(),
  everStarted: true,
}]));
store.init();

const db = new DatabaseSync(path.join(process.env.XDG_DATA_HOME, 'kilo', 'kilo.db'));
db.exec(`CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, title TEXT, model TEXT,
    tokens_input INTEGER, tokens_output INTEGER, tokens_cache_read INTEGER, time_created INTEGER, time_updated INTEGER);
  CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT);
  CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, data TEXT);`);
db.prepare('INSERT INTO session VALUES (?,?,?,?,?,?,?,?,?)')
  .run('ses_kilo_1', workdir, 'Kilo test', '{"id":"nvidia/nemotron"}', 120, 34, 0, 1000, 2000);
db.prepare('INSERT INTO message VALUES (?,?,?,?)')
  .run('u1', 'ses_kilo_1', 1010, JSON.stringify({ role: 'user' }));
db.prepare('INSERT INTO part VALUES (?,?,?,?,?)')
  .run('u1-p0', 'u1', 'ses_kilo_1', 1011, JSON.stringify({ type: 'text', text: 'hi from kilo' }));
db.prepare('INSERT INTO message VALUES (?,?,?,?)')
  .run('a1', 'ses_kilo_1', 1020, JSON.stringify({ role: 'assistant', finish: 'stop' }));
db.prepare('INSERT INTO part VALUES (?,?,?,?,?)')
  .run('a1-p0', 'a1', 'ses_kilo_1', 1021, JSON.stringify({ type: 'text', text: 'Hello from kilo' }));
db.close();

const session = store.get('kilo-test');

// The bug was a ReferenceError in findTrace(), which surfaced as HTTP 500.
const summary = await readTrace(session, { summary: true });
assert.equal(summary.harness, 'kilo');
assert.equal(summary.sessionId, 'ses_kilo_1');
assert.equal(summary.total, 2, 'both messages are read');
assert.deepEqual(summary.userTurns, [0]);
assert.equal(summary.title, 'Kilo test');
assert.deepEqual(summary.usage, { in: 120, out: 34, cacheRead: 0 });

const tail = await readTrace(session, { window: { at: 'tail', bytes: 131072, min: 2, version: 2 } });
assert.equal(tail.turns.length, 2);
assert.deepEqual(tail.turns.map((t) => t.role), ['user', 'assistant']);
assert.equal(tail.turns[0].blocks[0].text, 'hi from kilo');
assert.equal(tail.turns[1].blocks[0].text, 'Hello from kilo');

console.log('kilo-reader: ok');
