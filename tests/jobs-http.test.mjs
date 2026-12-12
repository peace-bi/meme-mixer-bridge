import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

test('authenticated batch and follow-up generation use the selected image first', { timeout: 12000 }, async t => {
  const folder = await mkdtemp(join(tmpdir(), 'mixer-bridge-test-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const executable = join(folder, 'mock-cli');
  const png = (await readFile(new URL('./fixtures/green.png', import.meta.url))).toString('base64');
  await writeFile(executable, `#!/usr/bin/env node
const assert = require('node:assert/strict');
if (process.argv.includes('--output-last-message')) {
  const fs = require('node:fs');
  assert.match(fs.readFileSync(0, 'utf8'), /Organize this meme/);
  fs.writeFileSync(process.argv[process.argv.indexOf('--output-last-message') + 1],
    JSON.stringify({ choices: ['Mango', 'Gold glasses', 'Office'] }));
  process.exit(0);
}
const send = value => process.stdout.write(JSON.stringify(value) + '\\n');
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') send({id,result:{codexHome:process.cwd()}});
  if (method === 'thread/start') send({id,result:{thread:{id:'thread'},sandbox:{type:'readOnly', networkAccess:false}}});
  if (method === 'turn/start') {
    const text = params.input[0].text;
    assert.match(text, /Mango/);
    if (text.includes('jump sequence')) {
      assert.match(text, /THREE equal columns by TWO equal rows/);
      assert.doesNotMatch(text, /no panels/);
    }
    if (text.includes('angrier')) {
      assert.match(text,/first attachment is the selected take/);
      assert.equal(params.input.length, 4);
    } else assert.equal(params.input.length, 3);
    send({id,result:{turn:{id:'turn'}}});
    const event = {threadId:'thread',turnId:'turn'};
    send({method:'item/completed',params:{...event,item:{type:'imageGeneration',result:'${png}'}}});
    send({method:'turn/completed',params:{...event,turn:{id:'turn',status:'completed'}}});
  }
});
`, { mode: 0o700 });
  const socket = createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const token = randomBytes(24).toString('hex');
  const child = fork(new URL('../bridge/server.mjs', import.meta.url), [], {
    env: { PATH: process.env.PATH, MEME_CODEX_BIN: executable, MEME_BRIDGE_PORT: String(port), MEME_BRIDGE_TOKEN: token },
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  t.after(() => child.kill());
  await once(child, 'message');
  const post = async (body, auth = token) => {
    const response = await fetch('http://127.0.0.1:' + port + '/jobs', {
      method: 'POST', headers: { Authorization: 'Bearer ' + auth, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    assert.equal(response.status, auth !== token ? 401 : body.op === 'start' ? 202 : 200);
    return response.json();
  };
  await post({ op: 'status' }, 'invalid-test');
  const ref = { name: 'Mango', dataUrl: 'data:image/png;base64,' + png };
  const details = images => fetch('http://127.0.0.1:' + port + '/remix', {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ layout: 'organize', provider: 'codex', prompt: '', images }),
  });
  assert.equal((await details([ref, ref])).status, 400);
  assert.deepEqual(await (await details([ref])).json(), { choices: ['Mango', 'Gold glasses', 'Office'] });
  for (const [editing, sprite] of [[false, false], [true, false], [false, true]]) {
    const count = editing ? 1 : 2;
    const { ids } = await post({ op: 'start', count, layout: 'generate', editing, sprite, provider: 'codex', joke: 'Monday!',
      prompt: editing ? 'angrier' : sprite ? 'jump sequence' : '', images: editing ? [{ ...ref, name: 'Selected take' }, ref, ref] : [ref, ref] });
    assert.equal(ids.length, count);
    for (const id of ids) {
      let job;
      for (let i = 0; i < 60; i++) {
        job = await post({ op: 'status', id });
        if (['done', 'failed'].includes(job.state)) break;
        await delay(50);
      }
      assert.equal(job.state, 'done', job.error);
      assert.equal(job.result.caption, 'Monday!');
      assert.equal(job.result.imageDataUrl, ref.dataUrl);
    }
    await post({ op: 'cancel', ids });
  }
});
