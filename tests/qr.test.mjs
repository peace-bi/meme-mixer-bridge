import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

test('pairing renders the same local code as the terminal prompt', { timeout: 8000 }, async t => {
  const script = new URL('../bridge/pair.mjs', import.meta.url);
  const qr = createRequire(script)('qrcode-terminal');
  const folder = await mkdtemp(join(tmpdir(), 'mixer-tailcat-test-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  await writeFile(join(folder, 'tailcat'), `#!/usr/bin/env node
if (process.env.MEME_BRIDGE_TOKEN) process.exit(1);
console.log(JSON.stringify({listenAddr:'tcFixtureOnly'}));
setInterval(()=>{},1000);
`, { mode: 0o700 });
  const token = 'test-only-fixture-code-1234567';
  const child = spawn(process.execPath, [fileURLToPath(script), '--qr'], {
    env: { PATH: folder + ':' + process.env.PATH, MEME_BRIDGE_PORT: String(port), MEME_BRIDGE_TOKEN: token },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  t.after(() => child.kill());
  let output = '';
  for await (const chunk of child.stdout) {
    output += chunk.toString();
    if (output.includes('Keep this terminal open.')) break;
  }
  const code = 'mm1.tcFixtureOnly.' + token;
  const expected = await new Promise(resolve => qr.generate(code, { small: true }, resolve));
  assert.ok(output.includes(code));
  assert.ok(output.includes(expected));
});
