import { createHash, randomBytes } from 'node:crypto';

const b64url = (value) => Buffer.from(value).toString('base64url');
const resourceKey = (url) => new URL(url).href;

function withTimeout(ms = 10000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return { signal: controller.signal, done: () => clearTimeout(timer) };
}

async function readJson(response) {
  const text = await response.text();
  try { return JSON.parse(text); } catch { return null; }
}

async function getJson(url, init) {
  const timeout = withTimeout();
  try {
    const response = await fetch(url, { ...init, signal: timeout.signal, headers: { accept: 'application/json', ...(init?.headers || {}) } });
    const body = await readJson(response);
    return { response, body };
  } finally {
    timeout.done();
  }
}

/**
 * Minimal OAuth 2.1 authorization-code + PKCE client for remote MCP servers.
 * It follows the standard metadata discovery chain the zoho-mcp README
 * documents: protected-resource metadata -> authorization-server metadata ->
 * dynamic client registration -> /authorize -> code exchange.
 */
export function createMcpOAuthService({ getTokens, setTokens }) {
  const pending = new Map();
  const completed = new Map();

  function prune() {
    const now = Date.now();
    for (const [state, flow] of pending) if (flow.expiresAt < now) pending.delete(state);
    for (const [state, flow] of completed) if (flow.at < now - 10 * 60_000) completed.delete(state);
  }

  async function discover(resourceUrl) {
    const url = new URL(resourceUrl);
    const origin = url.origin;
    let protectedResource = null;
    for (const candidate of [
      `${origin}/.well-known/oauth-protected-resource`,
      `${origin}/.well-known/oauth-protected-resource${url.pathname}`,
    ]) {
      try {
        const { response, body } = await getJson(candidate);
        if (response.ok && body) { protectedResource = body; break; }
      } catch { /* try the next well-known shape */ }
    }

    const issuer = protectedResource?.authorization_servers?.[0] || origin;
    const issuerBase = issuer.replace(/\/$/, '');
    let metadata = null;
    for (const candidate of [
      `${issuerBase}/.well-known/oauth-authorization-server`,
      `${issuerBase}/.well-known/openid-configuration`,
    ]) {
      try {
        const { response, body } = await getJson(candidate);
        if (response.ok && body?.authorization_endpoint) { metadata = body; break; }
      } catch { /* try the next well-known shape */ }
    }
    if (!metadata) throw new Error('The server did not publish OAuth authorization-server metadata');

    return {
      resource: protectedResource?.resource || url.href,
      scopes: Array.isArray(protectedResource?.scopes_supported) && protectedResource.scopes_supported.length
        ? protectedResource.scopes_supported
        : metadata.scopes_supported || [],
      metadata,
    };
  }

  async function register(metadata, redirectUri, clientName, requestedScopes) {
    if (!metadata.registration_endpoint) {
      return { client_id: 'chatgpt-mcp-client', token_endpoint_auth_method: 'none' };
    }
    const { response, body } = await getJson(metadata.registration_endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: clientName,
        redirect_uris: [redirectUri],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
        ...(requestedScopes.length ? { scope: requestedScopes.join(' ') } : {}),
      }),
    });
    if (!response.ok || !body?.client_id) {
      throw new Error(`Client registration failed (HTTP ${response.status})`);
    }
    return body;
  }

  async function start(resourceUrl, redirectUri, { clientName = 'Agent Manager', scopes = '' } = {}) {
    prune();
    const discovery = await discover(resourceUrl);
    const requested = scopes.trim()
      ? scopes.trim().split(/\s+/)
      : discovery.scopes;
    const registration = await register(discovery.metadata, redirectUri, clientName, requested);

    const state = randomBytes(24).toString('hex');
    const verifier = b64url(randomBytes(48));
    const challenge = b64url(createHash('sha256').update(verifier).digest());

    const authorize = new URL(discovery.metadata.authorization_endpoint);
    authorize.searchParams.set('response_type', 'code');
    authorize.searchParams.set('client_id', registration.client_id);
    authorize.searchParams.set('redirect_uri', redirectUri);
    authorize.searchParams.set('code_challenge', challenge);
    authorize.searchParams.set('code_challenge_method', 'S256');
    authorize.searchParams.set('state', state);
    authorize.searchParams.set('resource', discovery.resource);
    if (requested.length) authorize.searchParams.set('scope', requested.join(' '));

    pending.set(state, {
      resource: discovery.resource,
      tokenEndpoint: discovery.metadata.token_endpoint,
      clientId: registration.client_id,
      redirectUri,
      verifier,
      scopes: requested,
      expiresAt: Date.now() + 5 * 60_000,
    });

    return { authorizeUrl: authorize.href, state, expiresIn: 300, authServer: discovery.metadata.issuer };
  }

  async function exchange(state, code) {
    prune();
    const flow = pending.get(state);
    if (!flow) throw new Error('This sign-in attempt expired. Start OAuth again.');
    pending.delete(state);

    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: flow.redirectUri,
      client_id: flow.clientId,
      code_verifier: flow.verifier,
      resource: flow.resource,
    });
    const timeout = withTimeout();
    let response;
    let payload;
    try {
      response = await fetch(flow.tokenEndpoint, {
        method: 'POST',
        signal: timeout.signal,
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body,
      });
      payload = await readJson(response);
    } finally {
      timeout.done();
    }
    if (!response.ok || !payload?.access_token) {
      throw new Error(payload?.error_description || payload?.error || `Token exchange failed (HTTP ${response.status})`);
    }

    const tokens = {
      accessToken: payload.access_token,
      refreshToken: payload.refresh_token || null,
      tokenType: payload.token_type || 'Bearer',
      scope: payload.scope || flow.scopes.join(' '),
      expiresAt: Date.now() + Number(payload.expires_in || 3600) * 1000,
      obtainedAt: new Date().toISOString(),
    };
    await setTokens(flow.resource, tokens);
    completed.set(state, { ok: true, url: flow.resource, at: Date.now() });
    return { ok: true, url: flow.resource, expiresAt: tokens.expiresAt, scope: tokens.scope };
  }

  function fail(state, message) {
    if (state) completed.set(String(state), { ok: false, error: message, at: Date.now() });
  }

  function status(state) {
    prune();
    if (completed.has(state)) return completed.get(state);
    if (pending.has(state)) return { ok: false, pending: true, at: Date.now() };
    return { ok: false, error: 'Unknown or expired sign-in attempt', at: Date.now() };
  }

  async function accessToken(resourceUrl) {
    const key = resourceKey(resourceUrl);
    const tokens = await getTokens(key).catch(() => null);
    if (!tokens?.accessToken) return null;
    if (tokens.expiresAt && tokens.expiresAt - Date.now() > 60_000) return tokens.accessToken;
    if (!tokens.refreshToken) return null;

    // Refresh once and persist; a failed refresh falls back to no token.
    const discovery = await discover(key).catch(() => null);
    if (!discovery?.metadata?.token_endpoint) return null;
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: tokens.refreshToken,
      client_id: 'chatgpt-mcp-client',
      resource: discovery.resource,
    });
    try {
      const timeout = withTimeout();
      const response = await fetch(discovery.metadata.token_endpoint, {
        method: 'POST',
        signal: timeout.signal,
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body,
      });
      timeout.done();
      const payload = await readJson(response);
      if (!response.ok || !payload?.access_token) return null;
      const next = {
        ...tokens,
        accessToken: payload.access_token,
        refreshToken: payload.refresh_token || tokens.refreshToken,
        tokenType: payload.token_type || tokens.tokenType,
        expiresAt: Date.now() + Number(payload.expires_in || 3600) * 1000,
        obtainedAt: new Date().toISOString(),
      };
      await setTokens(discovery.resource, next);
      return next.accessToken;
    } catch {
      return null;
    }
  }

  return { start, exchange, fail, status, accessToken };
}
