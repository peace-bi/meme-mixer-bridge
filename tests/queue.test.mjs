import test from 'node:test';
import assert from 'node:assert/strict';
import { RenderQueue } from '../bridge/queue.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));
test('serial execution, status, cancellation and continued work', async () => {
  const pending = [];
  const queue = new RenderQueue((payload, signal) => new Promise((resolve, reject) => {
    pending.push(resolve);
    signal.addEventListener('abort', () => reject(Error('stop')));
  }));
  const [first, second, third, fourth] = queue.add({ layout: 'generate' }, 4);
  assert.equal(queue.read(first).state, 'running');
  assert.equal(queue.read(second).state, 'queued');
  assert.equal(pending.length, 1);
  pending.shift()('one');
  await tick();
  assert.equal(queue.read(first).result, 'one');
  assert.equal(queue.read(second).state, 'running');
  queue.cancel([second, third]);
  await tick();
  assert.equal(queue.read(second).state, 'failed');
  assert.equal(queue.read(fourth).state, 'running');
  assert.equal(pending.length, 2);
  pending.pop()('four');
  await tick();
  assert.equal(queue.read(fourth).result, 'four');
  assert.equal(queue.running, false);
  queue.cancel([first, fourth]);
});
test('reject invalid or excessive requests', () => {
  const queue = new RenderQueue(async () => ({}));
  assert.throws(() => queue.add({ layout: 'generate' }, 5));
  assert.throws(() => queue.add({ layout: 'grid' }, 1));
  for (let n = 0; n < 3; n++) queue.add({ layout: 'generate' }, 4);
  assert.throws(() => queue.add({ layout: 'generate' }, 1));
  queue.cancel([...queue.jobs.keys()]);
});
