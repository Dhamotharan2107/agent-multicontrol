import { useEffect, useMemo, useRef, useState } from 'react';
import * as api from '../api';
import type { McpProbeResult, McpServer } from '../api';

type Transport = 'stdio' | 'http' | 'sse';

interface SecretRow {
  key: string;
  value: string;
  masked: boolean;
}

const CLIENTS = ['Claude Code', 'opencode', 'Gemini CLI', 'Codex'];

const transportLabel: Record<Transport, string> = {
  stdio: 'STDIO',
  http: 'HTTP',
  sse: 'SSE',
};

function transportOf(server: McpServer): Transport {
  if (server.transport === 'sse') return 'sse';
  if (server.transport === 'stdio') return 'stdio';
  if (server.transport === 'http') return 'http';
  if (server.url) return 'http';
  return 'stdio';
}

function statusOf(server: McpServer): { tone: 'ok' | 'warn' | 'muted'; label: string } {
  const transport = transportOf(server);
  const endpoint = transport === 'stdio' ? server.command : server.url;
  if (!endpoint) return { tone: 'warn', label: 'Incomplete' };
  return { tone: 'ok', label: 'Configured' };
}

function endpointOf(server: McpServer): string {
  const transport = transportOf(server);
  if (transport === 'stdio') {
    return [server.command, ...(server.args || [])].filter(Boolean).join(' ');
  }
  return server.url || '';
}

function Icon({ name }: { name: 'plus' | 'server' | 'more' | 'edit' | 'copy' | 'trash' | 'eye' | 'eyeOff' | 'x' | 'lock' }) {
  const common = {
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.8,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
  };
  switch (name) {
    case 'plus':
      return <svg {...common}><path d="M12 5v14M5 12h14" /></svg>;
    case 'server':
      return <svg {...common}><rect x="3" y="4" width="18" height="7" rx="2" /><rect x="3" y="13" width="18" height="7" rx="2" /><path d="M7 7.5h.01M7 16.5h.01" /></svg>;
    case 'more':
      return <svg {...common}><circle cx="5" cy="12" r="1" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="1" fill="currentColor" stroke="none" /><circle cx="19" cy="12" r="1" fill="currentColor" stroke="none" /></svg>;
    case 'edit':
      return <svg {...common}><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" /></svg>;
    case 'copy':
      return <svg {...common}><rect x="9" y="9" width="12" height="12" rx="2" /><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1" /></svg>;
    case 'trash':
      return <svg {...common}><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6" /><path d="M10 11v5M14 11v5" /></svg>;
    case 'eye':
      return <svg {...common}><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" /></svg>;
    case 'eyeOff':
      return <svg {...common}><path d="M3 3l18 18" /><path d="M10.6 6.2A10.9 10.9 0 0 1 12 6c6.5 0 10 6 10 6a17.6 17.6 0 0 1-3 3.6M6.3 6.8C3.6 8.6 2 12 2 12s3.5 7 10 7a10.8 10.8 0 0 0 5.1-1.3" /><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" /></svg>;
    case 'x':
      return <svg {...common}><path d="M18 6 6 18M6 6l12 12" /></svg>;
    case 'lock':
      return <svg {...common}><rect x="4" y="10" width="16" height="11" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3" /></svg>;
  }
}

function TransportBadge({ type }: { type: Transport }) {
  return <span className={`mcp-badge mcp-badge--${type}`}>{transportLabel[type]}</span>;
}

function StatusDot({ server }: { server: McpServer }) {
  const status = statusOf(server);
  return (
    <span className={`mcp-status mcp-status--${status.tone}`} title={status.label}>
      <span className="mcp-status-dot" aria-hidden />
      {status.label}
    </span>
  );
}

function EmptyState() {
  return (
    <div className="mcp-empty">
      <div className="mcp-empty-icon" aria-hidden>
        <Icon name="server" />
      </div>
      <h3>No MCP servers yet</h3>
      <p>Connect a Model Context Protocol server to share tools and context with your coding agents.</p>
      <p className="mcp-empty-hint">Use “Add MCP Server” above to get started.</p>
      <div className="mcp-empty-clients" aria-label="Supported clients">
        {CLIENTS.map((client) => <span key={client}>{client}</span>)}
      </div>
    </div>
  );
}

function ServerRow({
  server,
  menuOpen,
  onToggleMenu,
  onEdit,
  onDuplicate,
  onDelete,
}: {
  server: McpServer;
  menuOpen: boolean;
  onToggleMenu: () => void;
  onEdit: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const endpoint = endpointOf(server);

  return (
    <li className="mcp-row">
      <div className="mcp-row-main">
        <div className="mcp-row-top">
          <span className="mcp-row-name">{server.name}</span>
          <TransportBadge type={transportOf(server)} />
          {server.auth === 'oauth' && <span className="mcp-badge mcp-badge--oauth">OAuth</span>}
          {server.auth === 'bearer' && <span className="mcp-badge mcp-badge--bearer">Bearer</span>}
          <StatusDot server={server} />
        </div>
        <code className="mcp-row-endpoint" title={endpoint}>{endpoint || 'No command or URL set'}</code>
        {server.env && Object.keys(server.env).length > 0 && (
          <span className="mcp-row-meta">
            {Object.keys(server.env).length} env {Object.keys(server.env).length === 1 ? 'var' : 'vars'}
          </span>
        )}
      </div>

      <div className="mcp-row-actions">
        <button type="button" className="btn-ghost btn-small" onClick={onEdit}>Edit</button>
        <div className="mcp-menu" ref={menuRef}>
          <button
            type="button"
            className="icon-btn mcp-menu-trigger"
            aria-label={`More actions for ${server.name}`}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={onToggleMenu}
          >
            <Icon name="more" />
          </button>
          {menuOpen && (
            <div className="mcp-menu-pop" role="menu">
              <button type="button" role="menuitem" onClick={onEdit}>
                <Icon name="edit" /> Edit
              </button>
              <button type="button" role="menuitem" onClick={onDuplicate}>
                <Icon name="copy" /> Duplicate
              </button>
              <button type="button" role="menuitem" className="danger" onClick={onDelete}>
                <Icon name="trash" /> Delete
              </button>
            </div>
          )}
        </div>
      </div>
    </li>
  );
}

const emptyRow = (): SecretRow => ({ key: '', value: '', masked: true });

function FieldError({ children }: { children?: string }) {
  if (!children) return null;
  return <span className="mcp-error-text" role="alert">{children}</span>;
}

export default function McpServersEditor() {
  const [servers, setServers] = useState<McpServer[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [menuOpen, setMenuOpen] = useState<string | null>(null);

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<McpServer | null>(null);
  const [name, setName] = useState('');
  const [transport, setTransport] = useState<Transport>('stdio');
  const [auth, setAuth] = useState<'none' | 'bearer' | 'oauth'>('none');
  const [oauthClientId, setOauthClientId] = useState('');
  const [oauthScopes, setOauthScopes] = useState('');
  const [probe, setProbe] = useState<{ state: 'idle' | 'testing' | 'done'; result?: McpProbeResult }>({ state: 'idle' });
  const [oauthFlow, setOauthFlow] = useState<{
    phase: 'idle' | 'starting' | 'waiting' | 'connected' | 'error';
    state?: string;
    message?: string;
    authorizeUrl?: string;
  }>({ phase: 'idle' });
  const [endpoint, setEndpoint] = useState('');
  const [argsText, setArgsText] = useState('');
  const [envRows, setEnvRows] = useState<SecretRow[]>([]);
  const [headerRows, setHeaderRows] = useState<SecretRow[]>([]);
  const [saving, setSaving] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [formError, setFormError] = useState('');

  const [deleteTarget, setDeleteTarget] = useState<McpServer | null>(null);
  const [deleting, setDeleting] = useState(false);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const deleteDialogRef = useRef<HTMLDivElement | null>(null);
  const nameRef = useRef<HTMLInputElement | null>(null);

  const refresh = async () => {
    try {
      const list = await api.listMcpServers();
      setServers(Array.isArray(list) ? list : []);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void refresh(); }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const close = (event: MouseEvent) => {
      if (!(event.target as Element).closest('.mcp-menu')) setMenuOpen(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(null);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), 3200);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const openCreate = () => {
    setEditing(null);
    setName('');
    setTransport('stdio');
    setAuth('none');
    setOauthClientId('');
    setOauthScopes('');
    setProbe({ state: 'idle' });
    setOauthFlow({ phase: 'idle' });
    setEndpoint('');
    setArgsText('');
    setEnvRows([]);
    setHeaderRows([]);
    setSubmitted(false);
    setFormError('');
    setFormOpen(true);
  };

  const openEdit = (server: McpServer) => {
    setEditing(server);
    setName(server.name);
    setTransport(transportOf(server));
    setAuth(server.auth || (server.headers?.Authorization ? 'bearer' : 'none'));
    setOauthClientId(server.oauth?.clientId || '');
    setOauthScopes(server.oauth?.scopes || '');
    setProbe({ state: 'idle' });
    setOauthFlow({ phase: 'idle' });
    setEndpoint(transportOf(server) === 'stdio' ? server.command || '' : server.url || '');
    setArgsText((server.args || []).join(' '));
    setEnvRows(Object.entries(server.env || {}).map(([key, value]) => ({ key, value, masked: true })));
    setHeaderRows(Object.entries(server.headers || {}).map(([key, value]) => ({ key, value, masked: true })));
    setSubmitted(false);
    setFormError('');
    setMenuOpen(null);
    setFormOpen(true);
  };

  const openDuplicate = (server: McpServer) => {
    openEdit(server);
    setEditing(null);
    let candidate = `${server.name}-copy`;
    let index = 2;
    const used = new Set(servers.map((item) => item.name));
    while (used.has(candidate)) candidate = `${server.name}-copy-${index++}`;
    setName(candidate);
    setNotice('Duplicated settings — review the name and save.');
    setMenuOpen(null);
  };

  const closeForm = () => {
    if (saving) return;
    setFormOpen(false);
    setEditing(null);
    setFormError('');
    setOauthFlow({ phase: 'idle' });
  };

  useEffect(() => {
    if (!formOpen) return;
    const focusTimer = window.setTimeout(() => nameRef.current?.focus(), 30);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeForm();
        return;
      }
      if (event.key !== 'Tab' || !dialogRef.current) return;
      const focusable = dialogRef.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [formOpen, saving]);

  useEffect(() => {
    if (!deleteTarget) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !deleting) {
        event.preventDefault();
        setDeleteTarget(null);
        return;
      }
      if (event.key !== 'Tab' || !deleteDialogRef.current) return;
      const focusable = deleteDialogRef.current.querySelectorAll<HTMLElement>('button:not([disabled])');
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [deleteTarget, deleting]);

  const runProbe = async () => {
    if (!endpoint.trim()) return;
    setProbe({ state: 'testing' });
    try {
      const result = await api.probeMcpServer(endpoint.trim(), withBearerScheme(toRecord(headerRows)));
      setProbe({ state: 'done', result });
      if (result.auth === 'oauth') setAuth('oauth');
    } catch (e) {
      setProbe({
        state: 'done',
        result: { ok: false, reachable: false, auth: 'unknown', error: e instanceof Error ? e.message : String(e) },
      });
    }
  };

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const data = event.data as { type?: string; ok?: boolean; state?: string; message?: string } | null;
      if (!data || data.type !== 'mcp-oauth') return;
      if (data.ok) {
        setOauthFlow({ phase: 'connected', state: data.state, message: 'OAuth connected. Tokens are stored on the server and never shown here.' });
        setNotice('OAuth connected.');
        window.setTimeout(() => { void runProbe(); }, 250);
        window.setTimeout(() => setFormOpen(false), 1600);
      } else {
        setOauthFlow({ phase: 'error', state: data.state, message: data.message || 'Sign-in failed.' });
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [endpoint]);

  useEffect(() => {
    if (oauthFlow.phase !== 'waiting' || !oauthFlow.state) return;
    let cancelled = false;
    const tick = async () => {
      try {
        const status = await api.getMcpOAuthStatus(oauthFlow.state!);
        if (cancelled) return;
        if (status.ok) {
          setOauthFlow({ phase: 'connected', state: oauthFlow.state, message: 'OAuth connected. Tokens are stored on the server and never shown here.' });
          setNotice('OAuth connected.');
          window.setTimeout(() => { void runProbe(); }, 250);
          window.setTimeout(() => setFormOpen(false), 1600);
        } else if (status.error && !status.pending) {
          setOauthFlow({ phase: 'error', state: oauthFlow.state, message: status.error });
        }
      } catch { /* keep polling while the popup finishes */ }
    };
    const timer = window.setInterval(tick, 2000);
    void tick();
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [oauthFlow.phase, oauthFlow.state]);

  const trimmedName = name.trim();
  const nameError = submitted && !trimmedName
    ? 'Name is required.'
    : submitted && !/^[A-Za-z0-9._-]+$/.test(trimmedName)
      ? 'Use letters, numbers, dots, hyphens, or underscores.'
      : servers.some((server) => server.name === trimmedName && server.name !== editing?.name)
        ? 'Another server already uses this name.'
        : '';
  const endpointError = submitted && !endpoint.trim()
    ? (transport === 'stdio' ? 'Command is required.' : 'URL is required.')
    : submitted && transport !== 'stdio' && !/^https?:\/\/\S+$/i.test(endpoint.trim())
      ? 'Enter a valid http:// or https:// URL.'
      : '';

  const envInvalid = envRows.some((row) => (row.key.trim() && !row.value) || (!row.key.trim() && row.value));
  const headerInvalid = headerRows.some((row) => (row.key.trim() && !row.value) || (!row.key.trim() && row.value));
  const hasAuthorization = headerRows.some((row) => /^authorization$/i.test(row.key.trim()) && row.value !== '');
  const bearerError = transport !== 'stdio' && auth === 'bearer' && !hasAuthorization
    ? 'Add an Authorization header, or switch to OAuth 2.1.'
    : '';
  const activeEnvInvalid = transport === 'stdio' && envInvalid;
  const activeHeaderInvalid = transport !== 'stdio' && headerInvalid;
  const canSave = !saving && !nameError && !endpointError && !activeEnvInvalid && !activeHeaderInvalid && !bearerError;

  const connectOAuth = async () => {
    if (!endpoint.trim()) return;
    // Open the window synchronously so the browser does not treat it as a
    // popup; the async discovery step happens after the window exists.
    const popup = window.open('', 'mcp-oauth', 'width=520,height=700');
    setOauthFlow({ phase: 'starting' });
    try {
      const flow = await api.startMcpOAuth(endpoint.trim(), oauthScopes, `Agent Manager · ${trimmedName || 'MCP'}`);
      setOauthFlow({
        phase: 'waiting',
        state: flow.state,
        authorizeUrl: flow.authorizeUrl,
        message: popup ? 'Complete the sign-in in the popup window.' : 'The popup was blocked. Open the sign-in link below.',
      });
      if (popup) popup.location.href = flow.authorizeUrl;
      else window.open(flow.authorizeUrl, 'mcp-oauth', 'width=520,height=700');
    } catch (e) {
      try { popup?.close(); } catch { /* already closed */ }
      setOauthFlow({ phase: 'error', message: e instanceof Error ? e.message : String(e) });
    }
  };

  const selectAuth = (next: 'none' | 'bearer' | 'oauth') => {
    setAuth(next);
    if (next === 'bearer' && !headerRows.some((row) => /^authorization$/i.test(row.key.trim()))) {
      setHeaderRows((rows) => [...rows, { key: 'Authorization', value: '', masked: true }]);
    }
  };

  const toRecord = (rows: SecretRow[]) => {
    const record: Record<string, string> = {};
    for (const row of rows) {
      if (row.key.trim() && row.value !== '') record[row.key.trim()] = row.value;
    }
    return record;
  };

  const withBearerScheme = (record: Record<string, string>) => {
    for (const key of Object.keys(record)) {
      if (/^authorization$/i.test(key) && record[key].trim() && !/\s/.test(record[key].trim())) {
        record[key] = `Bearer ${record[key].trim()}`;
      }
    }
    return record;
  };

  const save = async () => {
    setSubmitted(true);
    setFormError('');
    if (!trimmedName || !endpoint.trim()) return;
    if (transport !== 'stdio' && !/^https?:\/\/\S+$/i.test(endpoint.trim())) return;
    if (activeEnvInvalid || activeHeaderInvalid || bearerError) return;

    const value: McpServer = {
      name: trimmedName,
      transport,
      ...(transport === 'stdio'
        ? { command: endpoint.trim(), args: argsText.split(/\s+/).filter(Boolean) }
        : {
            url: endpoint.trim(),
            auth,
            ...(auth === 'oauth'
              ? { oauth: { ...(oauthClientId.trim() ? { clientId: oauthClientId.trim() } : {}), ...(oauthScopes.trim() ? { scopes: oauthScopes.trim() } : {}) } }
              : {}),
          }),
      env: toRecord(envRows),
      headers: withBearerScheme(toRecord(headerRows)),
    };

    const shouldConnect = transport !== 'stdio' && auth === 'oauth' && oauthFlow.phase !== 'connected';
    // Opened before the first await: browsers only allow a popup in the
    // synchronous part of the click that caused it.
    const popup = shouldConnect ? window.open('', 'mcp-oauth', 'width=520,height=700') : null;

    setSaving(true);
    try {
      const result = editing
        ? await api.updateMcpServer(editing.name, value, editing.revision)
        : await api.createMcpServer(trimmedName, value);
      if (result && result.ok === false) {
        throw new Error(result.error || 'The server was saved, but one or more CLI configs could not be updated.');
      }
      setNotice(editing ? `Updated ${trimmedName}.` : `Added ${trimmedName}.`);
      await refresh();

      if (shouldConnect) {
        try {
          const flow = await api.startMcpOAuth(endpoint.trim(), oauthScopes, `Agent Manager · ${trimmedName}`);
          setOauthFlow({
            phase: 'waiting',
            state: flow.state,
            authorizeUrl: flow.authorizeUrl,
            message: popup ? 'Sign in on the provider page that just opened.' : 'The popup was blocked. Open the sign-in link below.',
          });
          if (popup) popup.location.href = flow.authorizeUrl;
          return;
        } catch (e) {
          try { popup?.close(); } catch { /* already closed */ }
          setOauthFlow({ phase: 'error', message: e instanceof Error ? e.message : String(e) });
          return;
        }
      }

      closeForm();
    } catch (e) {
      try { popup?.close(); } catch { /* already closed */ }
      setFormError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.removeMcpServer(deleteTarget.name);
      setDeleteTarget(null);
      setNotice(`Deleted ${deleteTarget.name}.`);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setDeleteTarget(null);
    } finally {
      setDeleting(false);
    }
  };

  const updateRow = (
    setter: React.Dispatch<React.SetStateAction<SecretRow[]>>,
    index: number,
    patch: Partial<SecretRow>,
  ) => {
    setter((rows) => rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  };

  const secretRows = (
    rows: SecretRow[],
    setter: React.Dispatch<React.SetStateAction<SecretRow[]>>,
    kind: 'env' | 'header',
  ) => (
    <div className="mcp-secret-list">
      {rows.length === 0 && (
        <p className="mcp-muted-line">None added. Use the button below to add {kind === 'env' ? 'an environment variable' : 'a header'}.</p>
      )}
      {rows.map((row, index) => (
        <div className="mcp-secret-row" key={index}>
          <input
            className="mcp-input mcp-secret-key"
            value={row.key}
            onChange={(event) => updateRow(setter, index, { key: event.target.value })}
            placeholder={kind === 'env' ? 'API_KEY' : 'Authorization'}
            aria-label={`${kind === 'env' ? 'Environment variable' : 'Header'} ${index + 1} name`}
          />
          <div className="mcp-secret-value">
            <input
              className="mcp-input"
              type={row.masked ? 'password' : 'text'}
              value={row.value}
              onChange={(event) => updateRow(setter, index, { value: event.target.value })}
              placeholder={kind === 'env' ? 'Value' : 'Bearer …'}
              aria-label={`${kind === 'env' ? 'Environment variable' : 'Header'} ${index + 1} value`}
              autoComplete="off"
              spellCheck={false}
            />
            <button
              type="button"
              className="mcp-reveal"
              onClick={() => updateRow(setter, index, { masked: !row.masked })}
              aria-label={row.masked ? 'Reveal value' : 'Hide value'}
              title={row.masked ? 'Reveal value' : 'Hide value'}
            >
              <Icon name={row.masked ? 'eye' : 'eyeOff'} />
            </button>
          </div>
          <button
            type="button"
            className="icon-btn mcp-row-remove"
            onClick={() => setter((current) => current.filter((_, i) => i !== index))}
            aria-label={`Remove ${kind === 'env' ? 'environment variable' : 'header'} ${index + 1}`}
            title="Remove"
          >
            <Icon name="x" />
          </button>
        </div>
      ))}
      <button type="button" className="btn-ghost btn-small mcp-add-row" onClick={() => setter((current) => [...current, emptyRow()])}>
        <Icon name="plus" />
        Add {kind === 'env' ? 'variable' : 'header'}
      </button>
    </div>
  );

  const sorted = useMemo(() => [...servers].sort((a, b) => a.name.localeCompare(b.name)), [servers]);

  return (
    <section className="mcp-servers" aria-busy={loading}>
      <div className="mcp-toolbar">
        <div>
          <h3 className="mcp-toolbar-title">Configured servers</h3>
          <p className="mcp-toolbar-sub">
            {loading ? 'Loading…' : `${servers.length} ${servers.length === 1 ? 'server' : 'servers'} connected to your CLIs`}
          </p>
        </div>
        <button type="button" className="btn-primary" onClick={openCreate}>
          <Icon name="plus" />
          Add MCP Server
        </button>
      </div>

      {notice && <div className="mcp-banner mcp-banner--success" role="status">{notice}</div>}
      {error && (
        <div className="mcp-banner mcp-banner--danger" role="alert">
          <span>{error}</span>
          <button type="button" className="mcp-banner-close" onClick={() => setError('')} aria-label="Dismiss error">
            <Icon name="x" />
          </button>
        </div>
      )}

      {loading && servers.length === 0 ? (
        <div className="mcp-loading" aria-label="Loading MCP servers">
          <span className="skel" style={{ width: '60%' }} />
          <span className="skel" style={{ width: '40%' }} />
          <span className="skel" style={{ width: '50%' }} />
        </div>
      ) : sorted.length === 0 ? (
        <EmptyState />
      ) : (
        <ul className="mcp-list">
          {sorted.map((server) => (
            <ServerRow
              key={server.name}
              server={server}
              menuOpen={menuOpen === server.name}
              onToggleMenu={() => setMenuOpen((current) => (current === server.name ? null : server.name))}
              onEdit={() => openEdit(server)}
              onDuplicate={() => openDuplicate(server)}
              onDelete={() => { setMenuOpen(null); setDeleteTarget(server); }}
            />
          ))}
        </ul>
      )}

      {formOpen && (
        <div
          className="mcp-overlay"
          onMouseDown={(event) => { if (event.target === event.currentTarget) closeForm(); }}
        >
          <div
            className="mcp-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="mcp-form-title"
            ref={dialogRef}
          >
            <header className="mcp-dialog-head">
              <div>
                <h3 id="mcp-form-title">{editing ? 'Edit MCP server' : 'Add MCP server'}</h3>
                <p>Saved to the control plane and written to each CLI config.</p>
              </div>
              <button type="button" className="icon-btn" onClick={closeForm} aria-label="Close dialog" disabled={saving}>
                <Icon name="x" />
              </button>
            </header>

            <div className="mcp-dialog-body">
              {formError && <div className="mcp-banner mcp-banner--danger" role="alert">{formError}</div>}

              <div className="mcp-field">
                <label htmlFor="mcp-name">Name <span aria-hidden>*</span></label>
                <input
                  id="mcp-name"
                  ref={nameRef}
                  className={`mcp-input${nameError ? ' is-invalid' : ''}`}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="my-mcp-server"
                  disabled={Boolean(editing)}
                  aria-invalid={Boolean(nameError)}
                  aria-describedby={nameError ? 'mcp-name-error' : 'mcp-name-help'}
                  autoComplete="off"
                />
                {nameError ? (
                  <span id="mcp-name-error"><FieldError>{nameError}</FieldError></span>
                ) : (
                  <p className="mcp-help" id="mcp-name-help">
                    {editing ? 'The name cannot be changed after creation.' : 'Letters, numbers, dots, hyphens, and underscores.'}
                  </p>
                )}
              </div>

              <fieldset className="mcp-field mcp-fieldset">
                <legend>Transport</legend>
                <div className="mcp-seg" role="radiogroup" aria-label="Transport type">
                  {(['stdio', 'http', 'sse'] as Transport[]).map((option) => (
                    <button
                      key={option}
                      type="button"
                      role="radio"
                      aria-checked={transport === option}
                      className={transport === option ? 'is-active' : ''}
                      onClick={() => setTransport(option)}
                    >
                      {transportLabel[option]}
                    </button>
                  ))}
                </div>
                <p className="mcp-help">
                  {transport === 'stdio'
                    ? 'Runs a local process and communicates over standard input/output.'
                    : transport === 'http'
                      ? 'Connects to a streamable HTTP endpoint.'
                      : 'Connects to a Server-Sent Events endpoint.'}
                </p>
              </fieldset>

              <div className="mcp-field">
                <label htmlFor="mcp-endpoint">
                  {transport === 'stdio' ? 'Command' : 'URL'} <span aria-hidden>*</span>
                </label>
                <div className="mcp-endpoint-row">
                  <input
                    id="mcp-endpoint"
                    className={`mcp-input mono${endpointError ? ' is-invalid' : ''}`}
                    value={endpoint}
                    onChange={(event) => setEndpoint(event.target.value)}
                    placeholder={transport === 'stdio' ? 'npx' : 'https://mcp.example.com/mcp'}
                    aria-invalid={Boolean(endpointError)}
                    aria-describedby={endpointError ? 'mcp-endpoint-error' : undefined}
                    autoComplete="off"
                    spellCheck={false}
                  />
                  {transport !== 'stdio' && (
                    <button
                      type="button"
                      className="btn-secondary mcp-probe-btn"
                      onClick={runProbe}
                      disabled={!endpoint.trim() || probe.state === 'testing'}
                    >
                      {probe.state === 'testing' ? 'Testing…' : 'Test connection'}
                    </button>
                  )}
                </div>
                {endpointError && <span id="mcp-endpoint-error"><FieldError>{endpointError}</FieldError></span>}
                {transport !== 'stdio' && probe.state === 'done' && probe.result && (
                  <div className={`mcp-probe-result${probe.result.ok ? ' is-ok' : ' is-bad'}`} role="status">
                    {probe.result.reachable
                      ? `Reachable · HTTP ${probe.result.status} · ${
                          probe.result.authenticated
                            ? 'authorized'
                            : probe.result.auth === 'oauth'
                              ? 'OAuth 2.1 required'
                              : probe.result.auth === 'bearer'
                                ? 'bearer token required'
                                : 'no auth challenge'
                        }${probe.result.server ? ` · ${probe.result.server}` : ''}`
                      : `Unreachable — ${probe.result.error || 'no response'}`}
                  </div>
                )}
              </div>

              {transport !== 'stdio' && (
                <fieldset className="mcp-field mcp-fieldset">
                  <legend>Authentication</legend>
                  <div className="mcp-seg mcp-seg--auth" role="radiogroup" aria-label="Authentication type">
                    {(['none', 'bearer', 'oauth'] as const).map((option) => (
                      <button
                        key={option}
                        type="button"
                        role="radio"
                        aria-checked={auth === option}
                        className={auth === option ? 'is-active' : ''}
                        onClick={() => selectAuth(option)}
                      >
                        {option === 'none' ? 'None' : option === 'bearer' ? 'Bearer token' : 'OAuth 2.1'}
                      </button>
                    ))}
                  </div>
                  {auth === 'oauth' ? (
                    <>
                      <p className="mcp-help">
                        Sign in through the server's own OAuth page. Tokens are kept on the Manager server and never
                        rendered in this page. CLIs can also authenticate themselves on first use.
                      </p>
                      <div className="mcp-oauth-actions">
                        <button
                          type="button"
                          className="btn-primary mcp-oauth-btn"
                          onClick={connectOAuth}
                          disabled={!endpoint.trim() || oauthFlow.phase === 'starting' || oauthFlow.phase === 'waiting'}
                        >
                          {oauthFlow.phase === 'starting'
                            ? 'Discovering…'
                            : oauthFlow.phase === 'waiting'
                              ? 'Waiting for sign-in…'
                              : oauthFlow.phase === 'connected'
                                ? 'Reconnect OAuth'
                                : 'Connect with OAuth'}
                        </button>
                        {oauthFlow.phase === 'connected' && <span className="mcp-oauth-status is-ok">Authorized</span>}
                        {oauthFlow.phase === 'error' && <span className="mcp-oauth-status is-bad">Not authorized</span>}
                        {oauthFlow.phase === 'waiting' && oauthFlow.authorizeUrl && (
                          <a className="mcp-oauth-link" href={oauthFlow.authorizeUrl} target="_blank" rel="noreferrer">
                            Open sign-in page
                          </a>
                        )}
                      </div>
                      {oauthFlow.message && (
                        <p className={`mcp-help${oauthFlow.phase === 'error' ? ' mcp-help--error' : ''}`} role={oauthFlow.phase === 'error' ? 'alert' : 'status'}>
                          {oauthFlow.message}
                        </p>
                      )}
                      <div className="mcp-auth-grid">
                        <div className="mcp-field">
                          <label htmlFor="mcp-oauth-client">Client ID <span className="mcp-optional">optional</span></label>
                          <input
                            id="mcp-oauth-client"
                            className="mcp-input mono"
                            value={oauthClientId}
                            onChange={(event) => setOauthClientId(event.target.value)}
                            placeholder="Dynamic registration is used when empty"
                            autoComplete="off"
                            spellCheck={false}
                          />
                        </div>
                        <div className="mcp-field">
                          <label htmlFor="mcp-oauth-scopes">Scopes <span className="mcp-optional">optional</span></label>
                          <input
                            id="mcp-oauth-scopes"
                            className="mcp-input mono"
                            value={oauthScopes}
                            onChange={(event) => setOauthScopes(event.target.value)}
                            placeholder="mcp:tools"
                            autoComplete="off"
                            spellCheck={false}
                          />
                        </div>
                      </div>
                    </>
                  ) : auth === 'bearer' ? (
                    <>
                      <p className="mcp-help">
                        Add an <code className="mcp-inline-code">Authorization</code> header below with
                        <code className="mcp-inline-code">Bearer &lt;token&gt;</code>. The value stays masked.
                      </p>
                      {bearerError && <FieldError>{bearerError}</FieldError>}
                    </>
                  ) : (
                    <p className="mcp-help">No authentication. The endpoint must accept unauthenticated requests.</p>
                  )}
                </fieldset>
              )}

              {transport === 'stdio' && (
                <div className="mcp-field">
                  <label htmlFor="mcp-args">Arguments</label>
                  <input
                    id="mcp-args"
                    className="mcp-input mono"
                    value={argsText}
                    onChange={(event) => setArgsText(event.target.value)}
                    placeholder="-y @modelcontextprotocol/server-filesystem /workspace"
                    aria-describedby="mcp-args-help"
                    autoComplete="off"
                    spellCheck={false}
                  />
                  <p className="mcp-help" id="mcp-args-help">Space-separated. Quoted arguments are not supported here.</p>
                </div>
              )}

              {transport === 'stdio' ? (
                <div className="mcp-field">
                  <span className="mcp-field-label">Environment variables</span>
                  <p className="mcp-help">Values are masked. They are only revealed when you ask.</p>
                  {secretRows(envRows, setEnvRows, 'env')}
                  {envInvalid && <FieldError>Every environment variable needs both a name and a value.</FieldError>}
                </div>
              ) : (
                <div className="mcp-field">
                  <span className="mcp-field-label">Headers</span>
                  <p className="mcp-help">
                    {auth === 'oauth'
                      ? 'Optional extra headers. OAuth tokens are added by the CLI, not stored here.'
                      : 'Optional request headers, for example an authorization token.'}
                  </p>
                  {secretRows(headerRows, setHeaderRows, 'header')}
                  {headerInvalid && <FieldError>Every header needs both a name and a value.</FieldError>}
                </div>
              )}
            </div>

            <footer className="mcp-dialog-foot">
              <button type="button" className="btn-secondary" onClick={closeForm} disabled={saving}>Cancel</button>
              <button type="button" className="btn-primary" onClick={save} disabled={!canSave}>
                {saving
                  ? 'Saving…'
                  : transport !== 'stdio' && auth === 'oauth' && oauthFlow.phase !== 'connected'
                    ? editing ? 'Save & connect' : 'Add & connect'
                    : editing ? 'Save changes' : 'Add server'}
              </button>
            </footer>
          </div>
        </div>
      )}

      {deleteTarget && (
        <div
          className="mcp-overlay"
          onMouseDown={(event) => { if (event.target === event.currentTarget && !deleting) setDeleteTarget(null); }}
        >
          <div className="mcp-dialog mcp-dialog--sm" role="alertdialog" aria-modal="true" aria-labelledby="mcp-delete-title" aria-describedby="mcp-delete-body" ref={deleteDialogRef}>
            <header className="mcp-dialog-head">
              <div>
                <h3 id="mcp-delete-title">Delete “{deleteTarget.name}”?</h3>
                <p id="mcp-delete-body">This removes the server from the control plane and from each CLI config. This cannot be undone.</p>
              </div>
            </header>
            <footer className="mcp-dialog-foot">
              <button type="button" className="btn-secondary" onClick={() => setDeleteTarget(null)} disabled={deleting} autoFocus>Cancel</button>
              <button type="button" className="btn-danger" onClick={confirmDelete} disabled={deleting}>
                {deleting ? 'Deleting…' : 'Delete server'}
              </button>
            </footer>
          </div>
        </div>
      )}
    </section>
  );
}
