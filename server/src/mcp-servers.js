import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

export class McpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const hash = (content) => createHash('sha256').update(content).digest('hex');

// MCP config file names and locations per CLI. Most files use the common
// `mcpServers` shape; Kilo (an opencode fork) keeps its own JSONC config under
// XDG_CONFIG_HOME with an `mcp` map and local/remote entries.
const MCP_CONFIGS = {
  claude: { dir: '.claude', file: 'mcp.json', rootKey: 'mcpServers', kind: 'common' },
  opencode: { dir: '.opencode', file: 'mcp-config.json', rootKey: 'mcpServers', kind: 'common' },
  gemini: { dir: '.gemini', file: 'config.json', rootKey: 'mcpServers', kind: 'common' },
  codex: { dir: '.codex', file: 'mcp-config.json', rootKey: 'mcpServers', kind: 'common' },
  kilo: { xdg: true, dir: 'kilo', file: 'kilo.jsonc', rootKey: 'mcp', kind: 'kilo' },
};

function mcpConfigPath(cli) {
  const config = MCP_CONFIGS[cli];
  if (!config) return null;
  const base = config.xdg
    ? (process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'))
    : os.homedir();
  return path.join(base, config.dir, config.file);
}

export function mcpConfigPaths() {
  return Object.keys(MCP_CONFIGS)
    .map((cli) => ({ cli, path: mcpConfigPath(cli) }))
    .filter((entry) => entry.path !== null);
}

// JSONC as Kilo writes it: comments and trailing commas are legal. The writer
// below emits plain JSON, which is valid JSONC too; the object's other keys are
// preserved even though comments are not.
function parseJsonc(text) {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (inString) {
      out += ch;
      if (ch === '\\') { out += next ?? ''; i++; } else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; out += ch; continue; }
    if (ch === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i++;
      continue;
    }
    // A comma directly before a closing bracket is a JSONC trailing comma.
    if (ch === ',') {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j])) j++;
      if (text[j] === '}' || text[j] === ']') continue;
    }
    out += ch;
  }
  return JSON.parse(out);
}

// `bad` means the file exists but could not be parsed. Such a file is never
// overwritten: silently dropping a user's config is worse than reporting the
// distribution failure.
function readMcpConfig(cli) {
  const config = MCP_CONFIGS[cli];
  const configPath = mcpConfigPath(cli);
  const rootKey = config.rootKey || 'mcpServers';
  try {
    if (!configPath || !fs.existsSync(configPath)) return { data: {}, servers: {}, rootKey, bad: false };
    const parsed = config.kind === 'kilo'
      ? parseJsonc(fs.readFileSync(configPath, 'utf8'))
      : JSON.parse(fs.readFileSync(configPath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { data: null, servers: {}, rootKey, bad: true };
    if (!parsed[rootKey] || typeof parsed[rootKey] !== 'object' || Array.isArray(parsed[rootKey])) parsed[rootKey] = {};
    return { data: parsed, servers: parsed[rootKey], rootKey, bad: false };
  } catch {
    return { data: null, servers: {}, rootKey, bad: true };
  }
}

// Best-effort: write only this server into each CLI config, preserving the
// other servers already in that file. A failure never fails the manifest write.
function distribute(name, value) {
  const results = [];
  for (const cli of Object.keys(MCP_CONFIGS)) {
    const configPath = mcpConfigPath(cli);
    try {
      const existing = readMcpConfig(cli);
      if (existing.bad) {
        results.push({ path: configPath, status: 'failed', error: 'existing config could not be parsed' });
        continue;
      }
      existing.servers[name] = MCP_CONFIGS[cli].kind === 'kilo'
        ? normalizeForKilo(value)
        : normalizeForCli(value);
      fs.mkdirSync(path.dirname(configPath), { recursive: true });
      fs.writeFileSync(configPath, `${JSON.stringify(existing.data, null, 2)}\n`, 'utf8');
      results.push({ path: configPath, status: 'installed' });
    } catch (e) {
      results.push({ path: configPath || cli, status: 'failed', error: e.message });
    }
  }
  return results;
}

function removeFromClients(name) {
  const results = [];
  for (const cli of Object.keys(MCP_CONFIGS)) {
    const configPath = mcpConfigPath(cli);
    try {
      if (!configPath || !fs.existsSync(configPath)) {
        results.push({ path: configPath || cli, status: 'absent' });
        continue;
      }
      const existing = readMcpConfig(cli);
      if (existing.bad) {
        results.push({ path: configPath, status: 'failed', error: 'existing config could not be parsed' });
        continue;
      }
      if (Object.prototype.hasOwnProperty.call(existing.servers, name)) {
        delete existing.servers[name];
        fs.writeFileSync(configPath, `${JSON.stringify(existing.data, null, 2)}\n`, 'utf8');
        results.push({ path: configPath, status: 'removed' });
      } else {
        results.push({ path: configPath, status: 'absent' });
      }
    } catch (e) {
      results.push({ path: configPath || cli, status: 'failed', error: e.message });
    }
  }
  return results;
}

function normalizeForCli(value) {
  const transport = value.transport === 'sse' ? 'sse' : value.url ? 'http' : 'stdio';
  if (transport === 'stdio') {
    const entry = { type: 'stdio', command: value.command };
    if (Array.isArray(value.args) && value.args.length) entry.args = value.args;
    if (value.env && Object.keys(value.env).length) entry.env = value.env;
    return entry;
  }
  const entry = { type: transport === 'sse' ? 'sse' : 'streamable-http', url: value.url };
  if (value.headers && Object.keys(value.headers).length) entry.headers = value.headers;
  return entry;
}

// Kilo/opencode config: a local server is `{type:'local', command:[...]}` and a
// remote one is `{type:'remote', url, headers}`. This is what `kilo mcp add`
// writes, so the manager produces the same shape.
function normalizeForKilo(value) {
  const transport = value.transport === 'sse' ? 'sse' : value.url ? 'http' : 'stdio';
  if (transport === 'stdio') {
    const command = [value.command, ...(Array.isArray(value.args) ? value.args : [])]
      .filter((part) => part !== undefined && part !== null)
      .map(String);
    const entry = { type: 'local', command, enabled: true };
    if (value.env && Object.keys(value.env).length) entry.environment = value.env;
    return entry;
  }
  const entry = { type: 'remote', url: value.url, enabled: true };
  if (value.headers && Object.keys(value.headers).length) entry.headers = value.headers;
  return entry;
}

const isUrl = (value) => /^https?:\/\//i.test(String(value || '').trim());

function normalizeServer(name, raw) {
  let value = raw;
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { throw new McpError(400, 'MCP server definition must be valid JSON'); }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new McpError(400, 'MCP server definition must be an object');
  }

  // A URL pasted into the command field is a remote server, not a stdio
  // command. Detecting it here keeps an old manifest entry usable.
  const commandIsUrl = isUrl(value.command);
  const url = typeof value.url === 'string' && value.url.trim()
    ? value.url.trim()
    : commandIsUrl ? String(value.command).trim() : '';
  const transport = value.transport === 'sse'
    ? 'sse'
    : value.transport === 'stdio' && !commandIsUrl
      ? 'stdio'
      : value.transport === 'http' || url
        ? 'http'
        : 'stdio';
  const serverName = typeof value.name === 'string' && value.name.trim() ? value.name.trim() : name;

  const server = {
    name: serverName,
    transport,
    updatedAt: new Date().toISOString(),
  };

  if (transport === 'stdio') {
    if (typeof value.command !== 'string' || !value.command.trim()) {
      throw new McpError(400, 'A command is required for a stdio MCP server');
    }
    server.command = value.command.trim();
    if (Array.isArray(value.args)) server.args = value.args.map((a) => String(a));
    server.auth = 'none';
  } else {
    if (!url) throw new McpError(400, 'A URL is required for an HTTP MCP server');
    server.url = url;
    const headers = value.headers && typeof value.headers === 'object' && !Array.isArray(value.headers)
      ? Object.fromEntries(Object.entries(value.headers)
        .filter(([key, val]) => key.trim() && val !== undefined && val !== null && String(val) !== '')
        .map(([key, val]) => [key.trim(), String(val)]))
      : {};
    for (const key of Object.keys(headers)) {
      if (/^authorization$/i.test(key) && !/\s/.test(headers[key].trim())) {
        headers[key] = `Bearer ${headers[key].trim()}`;
      }
    }
    if (Object.keys(headers).length) server.headers = headers;
    const requested = value.auth === 'oauth' || value.auth === 'bearer' || value.auth === 'none' ? value.auth : '';
    server.auth = requested || (headers.Authorization || headers.authorization ? 'bearer' : 'none');
    if (server.auth === 'oauth' && value.oauth && typeof value.oauth === 'object') {
      const oauth = {};
      if (typeof value.oauth.clientId === 'string' && value.oauth.clientId.trim()) oauth.clientId = value.oauth.clientId.trim();
      if (typeof value.oauth.scopes === 'string' && value.oauth.scopes.trim()) oauth.scopes = value.oauth.scopes.trim();
      if (Object.keys(oauth).length) server.oauth = oauth;
    }
  }

  if (value.env && typeof value.env === 'object' && !Array.isArray(value.env)) {
    const env = {};
    for (const [key, val] of Object.entries(value.env)) {
      if (key.trim() && val !== undefined && val !== null && String(val) !== '') env[key.trim()] = String(val);
    }
    if (Object.keys(env).length) server.env = env;
  }
  if (value.headers && typeof value.headers === 'object' && !Array.isArray(value.headers) && transport !== 'stdio') {
    const headers = {};
    for (const [key, val] of Object.entries(value.headers)) {
      if (key.trim() && val !== undefined && val !== null && String(val) !== '') headers[key.trim()] = String(val);
    }
    if (Object.keys(headers).length) server.headers = headers;
  }

  return server;
}

export function createMcpServersService({ stateRoot, io = fs, nonce = randomUUID }) {
  const manifest = path.join(stateRoot, 'mcp-servers-v1.json');
  let queue = Promise.resolve();
  const serial = (fn) => (...args) => {
    const result = queue.then(() => fn(...args));
    queue = result.catch(() => {});
    return result;
  };

  function load() {
    try {
      if (!io.existsSync(manifest)) return { version: 1, mcpServers: {}, oauthTokens: {} };
      const parsed = JSON.parse(io.readFileSync(manifest, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || !parsed.mcpServers || typeof parsed.mcpServers !== 'object') {
        return { version: 1, mcpServers: {}, oauthTokens: {} };
      }
      const oauthTokens = parsed.oauthTokens && typeof parsed.oauthTokens === 'object' ? parsed.oauthTokens : {};
      return { version: 1, mcpServers: parsed.mcpServers, oauthTokens };
    } catch {
      return { version: 1, mcpServers: {}, oauthTokens: {} };
    }
  }

  function persist(state) {
    io.mkdirSync(stateRoot, { recursive: true });
    const temp = path.join(stateRoot, `.mcp-${nonce()}.tmp`);
    io.writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
    io.renameSync(temp, manifest);
  }

  function revisionOf(server) {
    return hash(JSON.stringify(server));
  }

  function assertName(name) {
    if (typeof name !== 'string' || !name.trim()) throw new McpError(400, 'MCP server name is required');
    if (name.length > 128 || /[\u0000-\u001f/\\]/.test(name)) throw new McpError(400, 'Invalid MCP server name');
  }

  const outcome = (value, manifestState, targets, error) => {
    const ok = !error && manifestState === 'persisted' && targets.every((target) => target.status !== 'failed');
    return {
      ok,
      status: ok ? 'complete' : 'partial',
      source: 'manifest',
      manifest: manifestState,
      targets,
      ...(error ? { error } : {}),
      revision: revisionOf(value),
      value,
    };
  };

  return {
    list: serial(() => {
      const state = load();
      return Object.values(state.mcpServers)
        .filter((server) => server && typeof server === 'object')
        .map((server) => ({ ...server }))
        .sort((a, b) => String(a.name).localeCompare(String(b.name)));
    }),

    get: serial((name) => {
      assertName(name);
      const state = load();
      const server = state.mcpServers[name];
      if (!server) throw new McpError(404, 'MCP server not found');
      return { ...server, revision: revisionOf(server) };
    }),

    create: serial((name, raw) => {
      assertName(name);
      const state = load();
      if (state.mcpServers[name]) throw new McpError(409, `MCP server "${name}" already exists`);
      const value = normalizeServer(name, raw);
      value.name = name;
      value.createdAt = value.createdAt || new Date().toISOString();
      state.mcpServers[name] = value;
      try {
        persist(state);
      } catch (e) {
        return outcome(value, 'failed', [], e.message);
      }
      return outcome(value, 'persisted', distribute(name, value));
    }),

    update: serial((name, raw, revision) => {
      assertName(name);
      const state = load();
      const existing = state.mcpServers[name];
      if (!existing) throw new McpError(404, 'MCP server not found');
      if (revision && revision !== revisionOf(existing)) {
        throw new McpError(409, 'MCP server changed; refresh before saving');
      }
      const value = normalizeServer(name, raw);
      value.name = name;
      value.createdAt = existing.createdAt;
      state.mcpServers[name] = value;
      try {
        persist(state);
      } catch (e) {
        return outcome(value, 'failed', [], e.message);
      }
      return outcome(value, 'persisted', distribute(name, value));
    }),

    remove: serial((name) => {
      assertName(name);
      const state = load();
      if (!state.mcpServers[name]) throw new McpError(404, 'MCP server not found');
      const deletedUrl = state.mcpServers[name]?.url;
      delete state.mcpServers[name];
      if (deletedUrl && state.oauthTokens) {
        try { delete state.oauthTokens[new URL(deletedUrl).href]; } catch { /* invalid stored URL */ }
      }
      try {
        persist(state);
      } catch (e) {
        return { ok: false, status: 'partial', source: 'manifest', manifest: 'failed', targets: [], error: e.message };
      }
      return { ok: true, status: 'complete', source: 'manifest', manifest: 'persisted', targets: removeFromClients(name) };
    }),

    getOAuthTokens: serial((url) => {
      const key = new URL(url).href;
      const tokens = load().oauthTokens?.[key];
      return tokens && typeof tokens === 'object' ? { ...tokens } : null;
    }),

    setOAuthTokens: serial((url, tokens) => {
      const key = new URL(url).href;
      const state = load();
      state.oauthTokens = state.oauthTokens || {};
      if (tokens) state.oauthTokens[key] = tokens;
      else delete state.oauthTokens[key];
      persist(state);
      return Boolean(tokens);
    }),

    redistribute: serial(() => {
      const state = load();
      const results = [];
      for (const [name, value] of Object.entries(state.mcpServers)) {
        results.push({ name, ...outcome(value, 'persisted', distribute(name, value)) });
      }
      return { ok: results.every((result) => result.ok), results };
    }),
  };
}
