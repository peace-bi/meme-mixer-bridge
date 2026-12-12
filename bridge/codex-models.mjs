import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { BridgeError, subscriptionEnvironment } from './agents.mjs';

// Use the same CLI, subscription and disabled tools for discovery and generation.
// Stdio is the default. Config overrides also work on CLIs without newer feature flags.
export function spawnCodexServer(binary, cwd) {
  return spawn(binary, [
    'app-server',
    '--config', 'features.image_generation=true',
    '--config', 'features.shell_tool=false',
    '--config', 'features.unified_exec=false',
    '--config', 'features.apps=false',
    '--config', 'features.plugins=false',
    '--config', 'features.hooks=false',
    '--config', 'features.browser_use=false',
    '--config', 'features.computer_use=false',
    '--config', 'mcp_servers={}',
  ], { cwd, env: subscriptionEnvironment(), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
}

export function isModelSlug(value) {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(value);
}

const reachedTypes = new Set([
  'rate_limit_reached', 'workspace_owner_credits_depleted', 'workspace_member_credits_depleted',
  'workspace_owner_usage_limit_reached', 'workspace_member_usage_limit_reached',
]);

// Only explicit image generation buckets count. Other buckets (e.g. reviews or
// image uploads) and account details must never be mistaken for generation limits.
function isImageBucket(value) {
  return typeof value === 'string' && /^(?:codex[-_ ]?)?image(?:s|[-_ ]?gen(?:eration)?)$/i.test(value);
}

function usageSummary(result, unavailable) {
  const windows = [];
  let blocked = result.ordinaryUsageAllowed === false;
  let imageBlocked = false;
  function addBucket(key, bucket) {
    if (!bucket || typeof bucket !== 'object') return;
    const id = bucket.limitId || key;
    const scope = id === 'codex' ? 'Codex'
      : isImageBucket(id) || isImageBucket(bucket.limitName) ? 'Images' : undefined;
    if (!scope) return;
    // Usage percentages and reset times are descriptive, never permission signals.
    if (bucket.spendControlReached === true || reachedTypes.has(bucket.rateLimitReachedType)) {
      if (scope === 'Images') imageBlocked = true;
      else blocked = true;
    }
    for (const window of [bucket.primary, bucket.secondary]) {
      const usedPercent = window?.usedPercent;
      if (!Number.isInteger(usedPercent) || usedPercent < 0 || usedPercent > 100) continue;
      const duration = window.windowDurationMins;
      const reset = window.resetsAt;
      const windowDurationMins = Number.isSafeInteger(duration) && duration > 0 ? duration : null;
      const resetsAt = Number.isSafeInteger(reset) && reset > 0 && reset <= 253402300799 ? reset : null;
      if (!windows.some(w => w.scope === scope && w.usedPercent === usedPercent &&
          w.windowDurationMins === windowDurationMins && w.resetsAt === resetsAt)) {
        windows.push({ scope, usedPercent, windowDurationMins, resetsAt });
      }
    }
  }
  addBucket('codex', result.rateLimits);
  for (const [key, bucket] of Object.entries(result.rateLimitsByLimitId ?? {})) addBucket(key, bucket);
  if (!windows.length && !blocked && !imageBlocked) throw unavailable;
  return { windows, blocked, imageBlocked };
}

async function queryCodex(binary, cwd, limits) {
  const child = spawnCodexServer(binary, cwd);
  const closed = new Promise(resolve => child.once('close', resolve));
  const unavailable = new BridgeError(502, limits
    ? 'Codex usage is unavailable. Check that the desktop CLI is up to date and signed in.'
    : 'Could not list Codex models. Check your CLI version and sign-in, or choose Desktop default.');
  const lines = createInterface({ input: child.stdout });
  const timeout = setTimeout(() => lines.close(), 8000).unref();
  let bytes = 0;
  child.stdout.on('data', chunk => {
    bytes += chunk.length;
    if (bytes > 1024 * 1024) lines.close();
  });
  child.stderr.resume();
  child.on('error', () => lines.close());
  child.stdin.on('error', () => lines.close());
  const send = message => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  let id = 1;
  const models = new Set();
  try {
    send({ id, method: 'initialize', params: {
      clientInfo: { name: 'meme_mixer', version: '0.1.0' },
      capabilities: { experimentalApi: true },
    } });
    for await (const line of lines) {
      if (bytes > 1024 * 1024) throw unavailable;
      let message;
      try { message = JSON.parse(line); } catch { continue; }
      if (message?.id !== id || message.method) continue;
      if (message.error || !message.result) throw unavailable;
      const { data, nextCursor } = message.result;
      if (id === 1) {
        send({ method: 'initialized' });
        if (limits) {
          send({ id: ++id, method: 'account/rateLimits/read', params: { excludeResetCreditDetails: true } });
          continue;
        }
      } else if (limits) {
        return usageSummary(message.result, unavailable);
      } else {
        if (!Array.isArray(data)) throw unavailable;
        for (const entry of data) {
          // Older app servers omit inputModalities. The protocol default is text and image.
          if (!isModelSlug(entry?.model) || entry.hidden) continue;
          if (entry.inputModalities !== undefined &&
              (!Array.isArray(entry.inputModalities) || !entry.inputModalities.includes('image'))) continue;
          models.add(entry.model);
          if (models.size === 100) return [...models];
        }
        if (!nextCursor) return [...models];
        if (typeof nextCursor !== 'string' || id > 8) throw unavailable;
      }
      send({ id: ++id, method: 'model/list', params: {
        modelProvider: 'openai', includeHidden: false, limit: 100, cursor: nextCursor,
      } });
    }
    throw unavailable;
  } finally {
    clearTimeout(timeout);
    lines.close();
    child.stdin.end();
    child.kill();
    const force = setTimeout(() => child.kill('SIGKILL'), 500).unref();
    await closed;
    clearTimeout(force);
  }
}

async function readCodex(binary, limits) {
  if (!binary) throw new BridgeError(503, 'Install Codex on the bridge computer and sign in.');
  const cwd = await mkdtemp(join(tmpdir(), 'meme-mixer-codex-'));
  try {
    return await queryCodex(binary, cwd, limits);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

// Do not cache account state between checks or fetch it while listing models.
let checking;
export function codexLimits(binary) {
  checking ??= readCodex(binary, true).finally(() => { checking = undefined; });
  return checking;
}

let cache;
export async function codexModels(binary) {
  if (cache && cache.binary === binary && cache.expires > Date.now()) return cache.promise;
  const promise = readCodex(binary, false);
  cache = { binary, expires: Date.now() + 60_000, promise };
  try {
    return await promise;
  } catch (error) {
    if (cache?.promise === promise) cache = undefined;
    throw error;
  }
}
