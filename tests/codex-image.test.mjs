import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { generateCodexImage } from '../bridge/codex-image.mjs';

const png = await readFile(new URL('./fixtures/green.png', import.meta.url));
const request = {
  joke: 'Một ngày bình thường',
  prompt: 'A green frog',
  images: [{ name: 'Frog', extension: 'png', bytes: png }],
};

// Exercise the actual stdio adapter without a signed-in CLI, network or generation costs.
async function run(t, scenario, model) {
  const folder = await mkdtemp(join(tmpdir(), 'image-cli-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const executable = join(folder, 'fake-codex.cjs');
  await writeFile(executable, `#!/usr/bin/env node
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const scenario = ${JSON.stringify(scenario)};
const model = ${JSON.stringify(model)};
const png = '${png.toString('base64')}';
const secret = 'private-user-data';
assert.equal(process.argv[2], 'app-server');
for (const flag of ['features.image_generation=true', 'features.shell_tool=false',
  'features.unified_exec=false', 'features.apps=false', 'features.plugins=false',
  'features.hooks=false', 'features.browser_use=false', 'features.computer_use=false', 'mcp_servers={}']) {
  assert.ok(process.argv.includes(flag));
}
const send = msg => process.stdout.write(JSON.stringify(msg) + '\\n');
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const {id, method, params} = JSON.parse(line);
  if (method === 'initialize') return send({id, result: {codexHome:process.cwd()}});
  if (method === 'thread/start') {
    assert.equal(params.sandbox, 'read-only');
    assert.equal(params.approvalPolicy, 'never');
    assert.equal(params.ephemeral, true);
    assert.equal(params.modelProvider, 'openai');
    if (model) {
      assert.equal(params.model, model);
      assert.equal(params.allowProviderModelFallback, false);
    } else assert.ok(!('model' in params));
    if (scenario === 'invalid-model') return send({id, error: {code:-32000, message:secret, data:{codexErrorInfo:'modelNotFound'}}});
    return send({id, result: {thread:{id:'thread'}, sandbox:{type:'readOnly',networkAccess:scenario === 'unsafe'}}});
  }
  if (method !== 'turn/start') return;
  assert.equal(params.input[1].type, 'localImage');
  assert.equal(fs.readFileSync(params.input[1].path).toString('base64'), png);
  send({id, result: {turn:{id:'turn'}}});
  const event = {threadId:'thread',turnId:'turn'};
  const emit = (method, data) => send({method,params:{...event,...data}});
  const image = {type:'imageGeneration',id:'image',status:'completed'};
  const turn = {id:'turn',status:'completed',items:[]};
  if (scenario === 'limit') {
    emit('item/completed',{item:{...image,status:'failed',failure:{type:'usageLimitExceeded',limitId:secret,resetsAt:4102444800}}});
  } else if (scenario === 'no-reset') {
    turn.items.push({...image, status:'failed', failure:{type:'usageLimitExceeded',limitId:'401-'+secret,resetsAt:null}});
  } else if (scenario === 'policy') {
    turn.status = 'failed';
    turn.error = {message:'content_policy_violation '+secret};
  } else if (scenario === 'auth') {
    emit('error',{willRetry:false,error:{message:secret,codexErrorInfo:'unauthorized'}});
    turn.status = 'failed';
    turn.error = {message:'Generation failed'};
    turn.items.push({...image,status:'failed'});
  } else if (scenario === 'offline') {
    turn.error = {message:secret,codexErrorInfo:{responseStreamConnectionFailed:{httpStatusCode:null}}};
    turn.status = 'failed';
  } else if (scenario === 'unavailable') {
    turn.error = {message:'image_generation is disabled '+secret};
    turn.status = 'failed';
  } else if (scenario === 'file-id') {
    turn.items.push({...image,fileId:secret,result:''});
  } else if (scenario === 'text-only') {
    emit('error',{willRetry:true,error:{message:'429 '+secret}});
    emit('error',{threadId:'other',willRetry:false,error:{message:'401 '+secret}});
    turn.items.push({type:'agentMessage',text:secret});
  } else if (scenario === 'saved' || scenario === 'placeholder') {
    fs.mkdirSync('generated_images');
    const savedPath = path.resolve('generated_images','image.png');
    fs.writeFileSync(savedPath,Buffer.from(png,'base64'));
    turn.items.push({...image,savedPath,fileId:secret,result:scenario === 'placeholder' ? '[omitted]' : ''});
  } else if (scenario === 'outside') {
    turn.items.push({...image,savedPath:params.input[1].path});
  } else {
    emit('item/completed',{item:{...image,savedPath:path.resolve('missing.png'),result:png}});
    turn.items.push({type:'agentMessage',text:JSON.stringify({title:'Green'})});
  }
  emit('turn/completed',{turn});
});
`, { mode: 0o700 });
  return generateCodexImage(executable, { ...request, model }, new AbortController().signal);
}

test('uses the selected Codex model, reads inline data and preserves the submitted Vietnamese caption', async t => {
  const result = await run(t, 'inline', 'test-model');
  assert.equal(result.caption, request.joke);
  assert.equal(result.title, 'Green');
  assert.equal(result.imageDataUrl, 'data:image/png;base64,' + png.toString('base64'));
});

test('uses the CLI default when unspecified and reads a saved generated image', async t => {
  const result = await run(t, 'saved');
  assert.equal(result.imageDataUrl, 'data:image/png;base64,' + png.toString('base64'));
  assert.equal((await run(t, 'placeholder')).imageDataUrl, result.imageDataUrl);
});

for (const [scenario, expected] of [
  ['limit', /image limit.*2100-01-01 00:00 UTC/],
  ['no-reset', /image limit.*did not provide a future reset/],
  ['policy', /declined/],
  ['auth', /codex login/],
  ['offline', /connection/],
  ['unavailable', /image tool is unavailable/],
  ['invalid-model', /Choose another Codex model/],
  ['file-id', /only an image ID/],
  ['text-only', /without producing an image/],
  ['outside', /readable generated image/],
  ['unsafe', /read-only session/],
]) {
  test('reports a safe, specific Codex error for ' + scenario, async t => {
    await assert.rejects(run(t, scenario, 'test-model'), error => {
      assert.equal(error.status, 502);
      assert.match(error.message, expected);
      assert.doesNotMatch(error.message, /private-user-data/);
      return true;
    });
  });
}
