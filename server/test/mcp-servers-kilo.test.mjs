// The manager configures an MCP server once, then writes it into each CLI's own
// config. Kilo (an opencode fork) is the JSONC one: `~/.config/kilo/kilo.jsonc`
// with an `mcp` map of local/remote entries. The reader/writer must preserve the
// rest of that file (permissions, schema, other servers).
//
// Run with:  node test/mcp-servers-kilo.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-kilo-'));
process.env.HOME = path.join(TMP, 'home');
process.env.XDG_CONFIG_HOME = path.join(TMP, 'xdg');
fs.mkdirSync(path.join(process.env.XDG_CONFIG_HOME, 'kilo'), { recursive: true });

const { createMcpServersService, mcpConfigPaths } = await import('../src/mcp-servers.js');

const kiloConfig = path.join(process.env.XDG_CONFIG_HOME, 'kilo', 'kilo.jsonc');
fs.writeFileSync(kiloConfig, `{
  // user comments and trailing commas are valid JSONC
  "$schema": "https://app.kilo.ai/config.json",
  "permission": { "bash": { "ls *": "allow" } },
}\n`);
const service = createMcpServersService({ stateRoot: path.join(TMP, 'state') });

const paths = Object.fromEntries(mcpConfigPaths().map(({ cli, path: p }) => [cli, p]));
assert.equal(paths.kilo, kiloConfig, 'kilo config resolves under XDG_CONFIG_HOME');

const result = await service.create('zoho-mcp', {
  transport: 'http',
  url: 'https://zoho-mcp-ten.vercel.app/mcp',
  headers: { Authorization: 'Bearer test' },
  auth: 'bearer',
});
assert.equal(result.ok, true, 'create is complete');
assert.ok(result.targets.some((t) => t.path === kiloConfig && t.status === 'installed'));

let config = JSON.parse(fs.readFileSync(kiloConfig, 'utf8'));
assert.equal(config['$schema'], 'https://app.kilo.ai/config.json', 'other top-level keys survive');
assert.deepEqual(config.permission, { bash: { 'ls *': 'allow' } });
assert.deepEqual(config.mcp['zoho-mcp'], {
  type: 'remote',
  url: 'https://zoho-mcp-ten.vercel.app/mcp',
  enabled: true,
  headers: { Authorization: 'Bearer test' },
});

// A stdio server becomes Kilo's local command array with `environment`.
await service.create('local-one', {
  transport: 'stdio', command: '/usr/bin/node', args: ['server.js'], env: { TOKEN: 'x' },
});
config = JSON.parse(fs.readFileSync(kiloConfig, 'utf8'));
assert.deepEqual(config.mcp['local-one'], {
  type: 'local', command: ['/usr/bin/node', 'server.js'], enabled: true, environment: { TOKEN: 'x' },
});

// Removal takes only its own entry out, leaving the rest intact.
await service.remove('zoho-mcp');
config = JSON.parse(fs.readFileSync(kiloConfig, 'utf8'));
assert.equal(config.mcp['zoho-mcp'], undefined);
assert.ok(config.mcp['local-one'], 'other servers stay configured');
assert.deepEqual(config.permission, { bash: { 'ls *': 'allow' } });

// A malformed config is reported, never clobbered.
fs.writeFileSync(kiloConfig, '{ this is not JSONC');
const broken = await service.create('another', { transport: 'http', url: 'https://example.com/mcp' });
assert.equal(broken.ok, false, 'a broken config makes distribution partial');
assert.equal(fs.readFileSync(kiloConfig, 'utf8'), '{ this is not JSONC', 'the user file is left untouched');

fs.rmSync(TMP, { recursive: true, force: true });
console.log('mcp-servers-kilo: ok');
