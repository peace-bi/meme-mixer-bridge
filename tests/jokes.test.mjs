import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getRecipe } from '../bridge/agents.mjs';

const choices = ['Monday again?', 'Đang ngủ mà!', 'Five more minutes.'];

async function fixture(t, provider, output, layout = 'jokes') {
  const dir = await mkdtemp(join(tmpdir(), 'mixer-jokes-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const binary = join(dir, provider);
  await writeFile(binary, `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv;
const flag = key => args[args.indexOf(key) + 1];
const input = fs.readFileSync(0, 'utf8');
if (${layout === 'organize'} ? !input.includes('nickname') : !input.includes('Tiếng Việt') || !input.includes('sleepy')) process.exit(1);
const schema = JSON.parse(args.includes('--json-schema') ? flag('--json-schema') : fs.readFileSync(flag('--output-schema'), 'utf8'));
if (schema.properties.choices.maxItems !== 3) process.exit(2);
const recipe = { choices: ${JSON.stringify(output)} };
if (args.includes('--json-schema')) fs.writeSync(1, JSON.stringify({ type: 'result', structured_output: recipe }));
else fs.writeFileSync(flag('--output-last-message'), JSON.stringify(recipe));
`, { mode: 0o700 });
  const image = { name: 'photo.png', extension: 'png', mimeType: 'image/png', bytes: Buffer.from('fixture') };
  return getRecipe(binary, { provider, prompt: 'Tiếng Việt', joke: 'sleepy', images: layout === 'organize' ? [image] : [image, image], layout }, new AbortController().signal);
}

for (const provider of ['codex', 'claude']) {
  test(provider + ' returns three punchlines', async t => {
    assert.deepEqual(await fixture(t, provider, choices), { choices });
  });
}
for (const output of [['a', 'a ', 'b'], ['a', 'b', 'x'.repeat(121)], ['a', 'b']]) {
  test('invalid suggestions rejected, ' + output.join('').length + ' characters', async t => {
    await assert.rejects(fixture(t, 'codex', output), /three distinct jokes/);
  });
}

for (const provider of ['codex', 'claude']) {
  test(provider + ' suggests photo details', async t => {
    const fields = ['Mango', 'Gold glasses', 'Office'];
    assert.deepEqual(await fixture(t, provider, fields, 'organize'), { choices: fields });
    await assert.rejects(fixture(t, provider, ['Mango', 'x'.repeat(81), 'Office'], 'organize'), /Invalid photo/);
  });
}
