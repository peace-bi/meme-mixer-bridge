import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'meme-mixer-assistant-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cli = join(dir, 'mock-agent');
  await writeFile(cli, `#!/usr/bin/env node
const assert = require('node:assert/strict');
const fs = require('node:fs');
const args = process.argv.slice(2);
const flag = key => args[args.indexOf(key) + 1];
const claude = args.includes('--json-schema');
const input = fs.readFileSync(0, 'utf8');
const schema = JSON.parse(claude ? flag('--json-schema') : fs.readFileSync(flag('--output-schema')));
assert.equal(schema.additionalProperties, false);
assert.deepEqual(schema.required, ['action', 'query', 'joke', 'brief', 'reply']);
assert.deepEqual(schema.properties.action.enum, ['image', 'gif', 'search', 'collect']);
assert.equal(process.env.MEME_BRIDGE_TOKEN, undefined);
assert.equal(process.env.OPENAI_API_KEY, undefined);
assert.equal(fs.existsSync('images'), false);
let prompt = input;
if (claude) {
  const content = JSON.parse(input).message.content;
  assert.equal(content.length, 1);
  assert.equal(content[0].type, 'text');
  prompt = content[0].text;
  assert.equal(flag('--tools'), '');
  assert.ok(args.includes('--safe-mode'));
} else {
  assert.ok(!args.includes('--image'));
  assert.equal(flag('--sandbox'), 'read-only');
  assert.ok(args.includes('shell_tool'));
}
assert.match(prompt, /Use no tools/);
const { request } = JSON.parse(prompt.split('\\n').at(-1));
const result = JSON.parse(request);
if (claude) process.stdout.write(JSON.stringify({ type: 'result', structured_output: result }));
else fs.writeFileSync(flag('--output-last-message'), JSON.stringify(result));
`, { mode: 0o700 });
  const socket = createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const token = randomBytes(24).toString('hex');
  const child = fork(new URL('../bridge/server.mjs', import.meta.url), [], {
    env: { PATH: process.env.PATH, MEME_CODEX_BIN: cli, MEME_CLAUDE_BIN: cli, OPENAI_API_KEY: 'test-key',
      MEME_BRIDGE_PORT: String(port), MEME_BRIDGE_TOKEN: token },
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  t.after(() => child.kill());
  await once(child, 'message');
  return (body, auth = token, route = '/assistant') => fetch('http://127.0.0.1:' + port + route, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + auth, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('Home assistant plans are authenticated and text only', { timeout: 15000 }, async t => {
  const call = await fixture(t);
  assert.equal((await (await call(undefined, undefined, '/health')).json()).assistant, true);
  assert.equal((await call()).status, 405);
  assert.equal((await call({ provider: 'codex', text: 'cat' }, 'invalid')).status, 401);
  for (const request of [{ text: 'cat' }, { provider: 'codex', text: '  ' }, { provider: 'claude', text: 'x'.repeat(601) },
    { provider: 'codex', text: 'cat', images: [] }]) {
    assert.equal((await call(request)).status, 400);
  }
  assert.equal((await call({ provider: 'codex', text: 'x'.repeat(9000) })).status, 413);
  const draft = { query: 'cat', joke: 'Lại thứ hai rồi!', brief: 'Mèo tắt báo thức.', reply: 'Chọn ảnh cho chú mèo nhé.' };
  for (const [provider, action] of [['codex', 'gif'], ['claude', 'image'], ['codex', 'search'], ['claude', 'collect']]) {
    const plan = { action, ...draft };
    if (action === 'search' || action === 'collect') Object.assign(plan, { joke: '', brief: '' });
    const response = await call({ provider, text: JSON.stringify(plan) });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), plan);
  }
  for (const payload of [{ action: 'delete' }, { brief: '' }, { joke: 'x'.repeat(121) }, { query: 'https://example.com' },
    { brief: 'x'.repeat(401) }, { reply: 'x'.repeat(161) }, { query: 'x'.repeat(71) }, { extra: '' }]) {
    const response = await call({ provider: 'codex', text: JSON.stringify({ action: 'image', ...draft, ...payload }) });
    assert.equal(response.status, 502);
  }
});
