import { randomUUID } from 'node:crypto';
import { BridgeError } from './agents.mjs';

// A single worker protects the signed-in CLI. Results expire even if a phone disappears.
export class RenderQueue {
  jobs = new Map();
  running = false;
  constructor(render) { this.render = render; }

  add(payload, count) {
    if (payload.layout !== 'generate' || !Number.isInteger(count) || count < 1 || count > 4) {
      throw new BridgeError(400, 'Choose one to four generated takes.');
    }
    if (this.jobs.size + count > 12) throw new BridgeError(429, 'Queue full. Try again later.');
    const ids = Array.from({ length: count }, () => {
      const id = randomUUID();
      this.jobs.set(id, { payload, state: 'queued', controller: new AbortController() });
      return id;
    });
    void this.drain();
    return ids;
  }

  async drain() {
    if (this.running) return;
    this.running = true;
    try {
      for (const [id, job] of this.jobs) {
        if (job.state !== 'queued') continue;
        job.state = 'running';
        try {
          job.result = await this.render(job.payload, job.controller.signal);
          job.state = 'done';
        } catch (e) {
          job.state = 'failed';
          job.error = e instanceof BridgeError ? e.message : 'Generation failed. Check your agent and retry.';
        } finally {
          delete job.payload;
          if (this.jobs.has(id)) job.timer = setTimeout(() => this.jobs.delete(id), 1800000).unref();
        }
      }
    } finally { this.running = false; }
  }

  read(id) {
    const job = this.jobs.get(id);
    if (!job) return { state: 'failed', error: 'Job expired or bridge restarted. Generate again.' };
    return { state: job.state, result: job.result, error: job.error };
  }

  cancel(ids) {
    for (const id of ids) {
      const job = this.jobs.get(id);
      if (!job) continue;
      this.jobs.delete(id);
      clearTimeout(job.timer);
      job.controller.abort();
    }
  }
}
