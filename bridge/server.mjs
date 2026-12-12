import { RenderQueue } from './queue.mjs';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { BridgeError, discoverAgents, getRecipe, SPRITE_DIRECTION } from './agents.mjs';
import { generateCodexImage } from './codex-image.mjs';
import { codexLimits, codexModels, isModelSlug } from './codex-models.mjs';
import { imageMimeType } from './image-data.mjs';
import { generateLocalImage, readGeneratorConfig } from './local-generator.mjs';

const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
const MAX_BODY_BYTES = 25 * 1024 * 1024;

const host = process.env.MEME_BRIDGE_HOST || '127.0.0.1';
const port = Number(process.env.MEME_BRIDGE_PORT || 4317);
const token = process.env.MEME_BRIDGE_TOKEN || randomBytes(24).toString('base64url');
const allowedOrigins = new Set(
  (process.env.MEME_BRIDGE_ORIGINS || '').split(',').map((origin) => origin.trim()).filter(Boolean),
);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('Set MEME_BRIDGE_PORT to a port number between 1 and 65535.');
}
if (!/^[A-Za-z0-9_-]{24,128}$/.test(token)) {
  throw new Error('Set MEME_BRIDGE_TOKEN to 24–128 letters, digits, hyphens or underscores.');
}

const tokenHash = hash('Bearer ' + token);
const generatorConfig = readGeneratorConfig();
let activeRemix;
const jobs = new RenderQueue(async (payload, signal) => {
  const binary = (await discoverAgents())[payload.provider];
  if (!binary) throw new BridgeError(503, 'Selected agent unavailable.');
  return makeRemix(binary, payload, signal);
});

function hash(value) {
  return createHash('sha256').update(value).digest();
}

function allowOrigin(origin) {
  if (allowedOrigins.has(origin)) return true;
  try {
    const parsed = new URL(origin);
    return parsed.origin === origin &&
      ['http:', 'https:'].includes(parsed.protocol) &&
      ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname);
  } catch {
    return false;
  }
}

function send(response, status, body) {
  if (response.destroyed) return;
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(body));
}

function readJson(request, maxBytes = MAX_BODY_BYTES) {
  const length = Number(request.headers['content-length'] ?? 0);
  if (length > maxBytes) {
    request.resume();
    throw new BridgeError(413, 'The remix request is too large.');
  }

  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    request.on('data', (chunk) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > maxBytes) {
        tooLarge = true;
        reject(new BridgeError(413, 'The remix request is too large.'));
        return;
      }
      chunks.push(chunk);
    });
    request.on('aborted', () => reject(new BridgeError(499, 'Remix canceled.')));
    request.on('error', reject);
    request.on('end', () => {
      if (tooLarge) return;
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new BridgeError(400, 'Send the remix request as valid JSON.'));
      }
    });
  });
}

function decodeImage(image, index) {
  const label = 'Image ' + (index + 1);
  if (typeof image?.name !== 'string' || typeof image.dataUrl !== 'string') {
    throw new BridgeError(400, label + ' needs a name and an image data URL.');
  }
  const data = /^data:image\/(jpeg|png|webp);base64,/i.exec(image.dataUrl);
  if (!data) {
    throw new BridgeError(400, label + ' must be a JPEG, PNG or WebP image.');
  }
  const mime = data[1].toLowerCase();
  const encoded = image.dataUrl.slice(data[0].length);
  if (encoded.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4) {
    throw new BridgeError(413, label + ' exceeds the 3 MiB limit.');
  }
  if (encoded.length % 4 !== 0 || !/^[a-z0-9+/]+={0,2}$/i.test(encoded)) {
    throw new BridgeError(400, label + ' has invalid image data.');
  }
  const bytes = Buffer.from(encoded, 'base64');
  if (imageMimeType(bytes) !== 'image/' + mime) {
    throw new BridgeError(400, label + ' does not match its image format.');
  }
  return {
    name: image.name.trim().slice(0, 160) || label,
    mimeType: 'image/' + mime,
    extension: mime === 'jpeg' ? 'jpg' : mime,
    bytes,
  };
}

async function validateRequest(body, assistant = false) {
  if (!['codex', 'claude'].includes(body?.provider)) {
    throw new BridgeError(400, 'Choose Codex or Claude Code.');
  }
  if (assistant) {
    if (typeof body.text !== 'string' || !body.text.trim() || body.text.length > 600 || Object.keys(body).length !== 2) {
      throw new BridgeError(400, 'Send only a provider and a request of 1 to 600 characters.');
    }
    return { provider: body.provider, layout: 'assistant', prompt: body.text.trim(), images: [] };
  }
  if (!['stack', 'side-by-side', 'grid', 'scene', 'generate', 'jokes', 'organize'].includes(body.layout)) {
    throw new BridgeError(400, 'Choose a supported canvas layout.');
  }
  const generate = body.layout === 'generate';
  const model = body.model === undefined ? '' : body.model;
  if (model !== '' && (!generate || body.provider !== 'codex' || !isModelSlug(model))) {
    throw new BridgeError(400, 'Choose a Codex model for image or GIF generation only.');
  }
  const prompt = generate ? body.prompt ?? '' : body.prompt;
  if (typeof prompt !== 'string' || prompt.length > 800) {
    throw new BridgeError(400, 'Keep the remix brief under 800 characters.');
  }
  const editing = generate && body.editing === true;
  const references = body.images?.length - Number(editing);
  if (!Array.isArray(body.images) || (body.layout === "organize" ? references !== 1 : references < 2 || references > 6)) {
    throw new BridgeError(400, body.layout === 'organize' ? 'Choose one image.' : 'A remix requires 2 to 6 images.');
  }
  const joke = typeof body.joke === 'string' ? body.joke.trim() : '';
  if (generate && (!joke || joke.length > 140)) {
    throw new BridgeError(400, 'Enter a joke between 1 and 140 characters.');
  }
  if (model) {
    const { codex } = await discoverAgents();
    const available = await codexModels(codex);
    if (!available.includes(model)) {
      throw new BridgeError(400, 'This Codex model is unavailable. Choose another model or Desktop default.');
    }
  }
  return {
    provider: body.provider,
    model,
    layout: body.layout,
    prompt: prompt.trim(),
    joke,
    editing, sprite: generate && body.sprite === true, images: body.images.map(decodeImage),
  };
}

async function makeRemix(binary, payload, signal) {
  if (payload.layout !== 'generate') return await getRecipe(binary, payload, signal);
  if (payload.provider === 'codex') return await generateCodexImage(binary, payload, signal);
  if (!generatorConfig) {
    throw new BridgeError(503, 'Set MEME_IMAGE_GENERATOR_URL on the bridge computer to generate images with Claude Code.');
  }
  const recipe = await getRecipe(binary, payload, signal);
  const input = payload.sprite ? { ...recipe, visualPrompt: SPRITE_DIRECTION + '\n' + recipe.visualPrompt } : recipe;
  return await generateLocalImage(generatorConfig, input, signal);
}

async function handleRequest(request, response) {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Vary', 'Origin');

  const origin = request.headers.origin;
  if (origin) {
    if (!allowOrigin(origin)) {
      return send(response, 403, { error: 'Allow this app origin in MEME_BRIDGE_ORIGINS on the bridge.' });
    }
    response.setHeader('Access-Control-Allow-Origin', origin);
  }

  const route = request.url;
  if (!['/health', '/models', '/limits', '/remix', '/jobs', '/assistant'].includes(route)) {
    return send(response, 404, { error: 'Unknown bridge endpoint.' });
  }

  if (request.method === 'OPTIONS') {
    response.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    response.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    if (request.headers['access-control-request-private-network'] === 'true') {
      response.setHeader('Access-Control-Allow-Private-Network', 'true');
    }
    response.writeHead(204).end();
    return;
  }

  if (!timingSafeEqual(tokenHash, hash(request.headers.authorization ?? ''))) {
    return send(response, 401, { error: 'The bridge pairing token is missing or incorrect.' });
  }

  if (route === '/health' && request.method === 'GET') {
    const agents = await discoverAgents();
    const generatorProviders = {
      codex: Boolean(agents.codex),
      claude: Boolean(agents.claude && generatorConfig),
    };
    return send(response, 200, {
      providers: { codex: Boolean(agents.codex), claude: Boolean(agents.claude) },
      jobs: true, sprites: true, assistant: true, models: Boolean(agents.codex), demo: false,
      generator: generatorProviders.codex || generatorProviders.claude,
      generatorProviders,
    });
  }

  if ((route === '/models' || route === '/limits') && request.method === 'GET') {
    const { codex } = await discoverAgents();
    return send(response, 200, route === '/limits' ? await codexLimits(codex) : { models: await codexModels(codex) });
  }

  if (request.method !== 'POST' || route === '/health' || route === '/models' || route === '/limits') {
    return send(response, 405, { error: 'This bridge endpoint does not support that method.' });
  }

  if (!/^application\/json(?:;|$)/i.test(request.headers['content-type'] ?? '')) {
    return send(response, 415, { error: 'Send the remix request as application/json.' });
  }
  if (route === '/jobs') {
    const body = await readJson(request);
    if (body?.op === 'status') return send(response, 200, jobs.read(body.id));
    if (body?.op === 'cancel' && Array.isArray(body.ids) && body.ids.length <= 4) {
      jobs.cancel(body.ids);
      return send(response, 200, { ok: true });
    }
    if (body?.op !== 'start') throw new BridgeError(400, 'Invalid queue request.');
    const payload = await validateRequest(body);
    if (activeRemix) throw new BridgeError(409, 'Agent busy. Retry shortly.');
    return send(response, 202, { ids: jobs.add(payload, body.count) });
  }
  if (activeRemix || jobs.running) {
    return send(response, 409, { error: 'The bridge is already making a remix. Try again when it finishes.' });
  }

  const controller = new AbortController();
  activeRemix = controller;
  response.once('close', () => controller.abort());
  try {
    const assistant = route === '/assistant';
    const payload = await validateRequest(await readJson(request, assistant ? 8192 : MAX_BODY_BYTES), assistant);
    const agents = await discoverAgents();
    const binary = agents[payload.provider];
    if (!binary) {
      const name = payload.provider === 'codex' ? 'Codex' : 'Claude Code';
      throw new BridgeError(503, 'Install ' + name + ' on the bridge computer and sign in to your subscription.');
    }
    const recipe = await makeRemix(binary, payload, controller.signal);
    send(response, 200, recipe);
  } finally {
    activeRemix = undefined;
  }
}

const server = createServer({ headersTimeout: 10_000, requestTimeout: 45_000 }, (request, response) => {
  handleRequest(request, response).catch((error) => {
    if (error instanceof BridgeError) {
      if (error.status === 413) response.setHeader('Connection', 'close');
      return send(response, error.status, { error: error.message });
    }
    console.error('Remix bridge error', error.code || error.name);
    send(response, 500, { error: 'The bridge could not complete this request.' });
  });
});

server.on('error', (error) => {
  console.error('Could not start the remix bridge', error.message);
  process.exitCode = 1;
});

server.listen(port, host, () => {
  const address = host.includes(':') ? '[' + host + ']' : host;
  console.log('Meme Mixer bridge listening at http://' + address + ':' + port);
  if (process.send) process.send({ ready: true });
  else console.log('Pairing token: ' + token);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    jobs.cancel([...jobs.jobs.keys()]);
    activeRemix?.abort();
    server.close();
    server.closeIdleConnections();
  });
}
