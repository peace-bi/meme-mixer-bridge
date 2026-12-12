import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { codexModels } from '../bridge/codex-models.mjs';

test('Codex models require pairing and only apply to selected image and GIF jobs', { timeout: 15000 }, async t => {
  const folder = await mkdtemp(join(tmpdir(), 'mixer-models-test-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const executable = join(folder, 'mock-cli');
  const log = join(folder, 'calls');
  const usage = join(folder, 'usage.json');
  const png = (await readFile(new URL('./fixtures/green.png', import.meta.url))).toString('base64');
  await writeFile(executable, `#!/usr/bin/env node
const assert = require('node:assert/strict');
assert.equal(process.env.MEME_BRIDGE_TOKEN, undefined);
assert.equal(process.env.OPENAI_API_KEY, undefined);
assert.equal(process.argv[2], 'app-server');
for (const flag of ['features.shell_tool=false','mcp_servers={}', 'features.image_generation=true']) {
  assert.ok(process.argv.includes(flag));
}
const record = what => require('node:fs').appendFileSync(${JSON.stringify(log)}, what + '\\n');
const send = value => process.stdout.write(JSON.stringify(value) + '\\n');
let initialized = false;
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') return send({id,result:{codexHome:process.cwd()}});
  if (method === 'initialized') { initialized = true; return; }
  assert.ok(initialized);
  if (method === 'model/list') {
    assert.equal(params.modelProvider, 'openai');
    assert.equal(params.includeHidden, false);
    record(params.cursor || 'catalog');
    if (!params.cursor) {
      send({id,result:{data:[
        {model:'vision-1.0',id:'internal-label',inputModalities:['text','image']},
        {model:'hidden',hidden:true}, {model:'text-only',inputModalities:['text']},
        {model:'../path'}, {model:'--bad'}, {model:'hello world'}, {model:123}, null
      ],nextCursor:'page-2'}});
    } else {
      assert.equal(params.cursor, 'page-2');
      send({id,result:{data:[{model:'vision-1.0'}, {model:'vision_2'}]}});
    }
  } else if (method === 'account/rateLimits/read') {
    assert.deepEqual(params, { excludeResetCreditDetails: true });
    record('limits');
    send({id,...JSON.parse(require('node:fs').readFileSync(${JSON.stringify(usage)}, 'utf8'))});
  } else if (method === 'thread/start') {
    record(params.model || 'default');
    send({id,result:{thread:{id:'thread'},sandbox:{type:'readOnly',networkAccess:false}}});
  } else if (method === 'turn/start') {
    send({id,result:{turn:{id:'turn'}}});
    send({method:'turn/completed',params:{threadId:'thread',turn:{
      id:'turn',status:'completed',items:[{type:'imageGeneration',result:'${png}'}]
    }}});
  } else assert.fail(method);
});
`, { mode: 0o700 });
  const socket = createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const token = randomBytes(24).toString('hex');
  const child = fork(new URL('../bridge/server.mjs', import.meta.url), [], {
    env: { PATH: process.env.PATH, MEME_CODEX_BIN: executable, MEME_BRIDGE_PORT: String(port),
      MEME_BRIDGE_TOKEN: token, OPENAI_API_KEY: 'test-key' },
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  t.after(() => child.kill());
  await once(child, 'message');
  const call = (route, body, auth = token) => fetch('http://127.0.0.1:' + port + route, {
    method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + auth, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const ref = { name: 'Photo', dataUrl: 'data:image/png;base64,' + png };
  const draft = { provider: 'codex', layout: 'generate', images: [ref, ref], joke: 'Monday!' };
  assert.equal((await call('/models', undefined, 'invalid')).status, 401);
  assert.equal((await call('/models', {})).status, 405);
  assert.equal((await call('/limits', undefined, 'invalid')).status, 401);
  assert.equal((await call('/limits', {})).status, 405);
  assert.equal((await (await call('/health')).json()).models, true);
  for (const model of [undefined, '']) assert.equal((await call('/remix', { ...draft, model })).status, 200);
  assert.equal(await readFile(log, 'utf8'), 'default\ndefault\n');
  const responses = await Promise.all([call('/models'), call('/models')]);
  for (const response of responses) assert.deepEqual(await response.json(), { models: ['vision-1.0', 'vision_2'] });
  for (const model of ['hidden', 'text-only', 'unknown', '--bad', null, 42, ['vision_2'], 'a'.repeat(65)]) {
    assert.equal((await call('/jobs', { ...draft, op: 'start', count: 1, model })).status, 400);
  }
  for (const overrides of [{ provider: 'claude' }, { layout: 'jokes', prompt: '' }]) {
    assert.equal((await call('/remix', { ...draft, ...overrides, model: 'vision_2' })).status, 400);
  }
  const edit = { ...draft, editing: true, images: [ref, ref, ref], model: 'vision-1.0' };
  assert.equal((await call('/remix', edit)).status, 200);
  const job = await call('/jobs', { ...draft, op: 'start', count: 1, sprite: true, model: 'vision_2' });
  assert.equal(job.status, 202);
  const { ids: [id] } = await job.json();
  let result;
  for (let i = 0; i < 60; i++) {
    result = await (await call('/jobs', { op: 'status', id })).json();
    if (['done', 'failed'].includes(result.state)) break;
    await delay(50);
  }
  assert.equal(result.state, 'done', result.error);
  assert.equal(await readFile(log, 'utf8'), 'default\ndefault\ncatalog\npage-2\nvision-1.0\nvision_2\n');

  await t.test('usage is read on demand, scoped and stripped of private details', async () => {
    const check = async (reply, status = 200) => {
      await writeFile(usage, JSON.stringify(reply));
      const response = await call('/limits');
      assert.equal(response.status, status);
      return response.json();
    };
    const codex = {
      limitId: 'codex', limitName: 'Private name', credits: { balance: '500' },
      primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: 1940000000 },
      secondary: { usedPercent: 25, windowDurationMins: 10080, resetsAt: null },
    };
    const images = { primary: { usedPercent: 85 }, rateLimitReachedType: 'rate_limit_reached' };
    const result = {
      accountId: 'secret', ordinaryUsageAllowed: null, rateLimitResetCredits: { availableCount: 1 },
      rateLimits: codex, rateLimitsByLimitId: {
        codex, image_generation: images, 'image-upload': { spendControlReached: true },
        code_review: { primary: { usedPercent: 90 }, spendControlReached: true },
      },
    };
    assert.deepEqual(await check({ result }), {
      windows: [
        { scope: 'Codex', ...codex.primary },
        { scope: 'Codex', ...codex.secondary },
        { scope: 'Images', usedPercent: 85, windowDurationMins: null, resetsAt: null },
      ],
      blocked: false, imageBlocked: true,
    });
    const ordinary = { rateLimits: { primary: { usedPercent: 100, resetsAt: 100 } } };
    assert.deepEqual(await check({ result: ordinary }), {
      windows: [{ scope: 'Codex', usedPercent: 100, windowDurationMins: null, resetsAt: 100 }],
      blocked: false, imageBlocked: false,
    });
    for (const state of [{ ordinaryUsageAllowed: false }, { rateLimits: { spendControlReached: true } },
      { rateLimits: { rateLimitReachedType: 'workspace_member_usage_limit_reached' } }]) {
      assert.deepEqual(await check({ result: { rateLimits: {}, ...state } }), {
        windows: [], blocked: true, imageBlocked: false,
      });
    }
    for (const reply of [{ error: { message: 'secret account unauthorized' } }, { result: { rateLimits: {} } }]) {
      const { error } = await check(reply, 502);
      assert.match(error, /usage is unavailable/);
      assert.doesNotMatch(error, /secret/);
    }
  });
});

test('failed Codex discovery keeps private diagnostics local and can be retried', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'mixer-models-retry-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cli = join(dir, 'mock-cli');
  await assert.rejects(codexModels(null), { status: 503 });
  await writeFile(cli, `#!/usr/bin/env node
console.log(JSON.stringify({ id:1, error:{message:'secret account details'} }));
`, { mode: 0o700 });
  await assert.rejects(codexModels(cli), error => error.status === 502 && !error.message.includes('secret'));
  await writeFile(cli, `#!/usr/bin/env node
require('node:readline').createInterface({input:process.stdin}).on('line', line => {
  const {id} = JSON.parse(line);
  if (id) console.log(JSON.stringify({id, result:{data:[]}}));
});
`);
  assert.deepEqual(await codexModels(cli), []);
});
