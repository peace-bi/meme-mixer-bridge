import { Agent, request } from 'node:http';
import { BridgeError, IMAGE_SIZE_DIRECTION } from './agents.mjs';
import { decodeGeneratedImage, MAX_GENERATED_IMAGE_BYTES } from './image-data.mjs';

const MAX_RESPONSE_BYTES = Math.ceil(MAX_GENERATED_IMAGE_BYTES / 3) * 4 + 64 * 1024;
const GENERATOR_TIMEOUT = 150_000;
const loopbackAgent = new Agent({ keepAlive: false });

export function readGeneratorConfig() {
  const endpoint = process.env.MEME_IMAGE_GENERATOR_URL?.trim();
  if (!endpoint) return null;

  let url;
  try {
    url = new URL(endpoint);
  } catch {
    throw new Error('Set MEME_IMAGE_GENERATOR_URL to a valid loopback HTTP URL.');
  }
  if (url.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
      url.username || url.password || url.href.includes('?') || url.href.includes('#')) {
    throw new Error('Use a loopback HTTP URL in MEME_IMAGE_GENERATOR_URL, without credentials, query or fragment.');
  }
  if (url.hostname === 'localhost') url.hostname = '127.0.0.1';

  const size = process.env.MEME_IMAGE_GENERATOR_SIZE?.trim() || '1024x1024';
  if (!/^[1-9][0-9]{0,3}x[1-9][0-9]{0,3}$/.test(size)) {
    throw new Error('Use a width and height such as 1024x1024 in MEME_IMAGE_GENERATOR_SIZE.');
  }

  return { url, size, model: process.env.MEME_IMAGE_GENERATOR_MODEL?.trim() };
}

function requestImage(config, prompt, signal) {
  const deadline = AbortSignal.timeout(GENERATOR_TIMEOUT);
  const combinedSignal = AbortSignal.any([signal, deadline]);
  const body = JSON.stringify({
    prompt: `${prompt}\n\n${IMAGE_SIZE_DIRECTION}`,
    n: 1,
    size: config.size,
    response_format: 'b64_json',
    ...(config.model ? { model: config.model } : {}),
  });

  return new Promise((resolve, reject) => {
    function handleError() {
      if (signal.aborted) {
        reject(new BridgeError(499, 'Remix canceled.'));
      } else if (deadline.aborted) {
        reject(new BridgeError(504, 'The local image generator took too long. Try again.'));
      } else {
        reject(new BridgeError(502, 'Could not reach the local image generator. Check its address and status.'));
      }
    }

    const outgoing = request(config.url, {
      method: 'POST',
      agent: loopbackAgent,
      signal: combinedSignal,
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
      },
    }, (incoming) => {
      incoming.on('error', handleError);
      if (incoming.statusCode < 200 || incoming.statusCode >= 300) {
        reject(new BridgeError(502, 'The local image generator returned HTTP ' + incoming.statusCode + '. Check its URL and model.'));
        incoming.destroy();
        return;
      }

      function rejectLargeResponse() {
        reject(new BridgeError(502, 'The local image generator returned an image that exceeds the bridge size limit.'));
        incoming.destroy();
      }

      if (Number(incoming.headers['content-length']) > MAX_RESPONSE_BYTES) {
        rejectLargeResponse();
        return;
      }

      const chunks = [];
      let bytes = 0;
      incoming.on('data', (chunk) => {
        bytes += chunk.length;
        if (bytes > MAX_RESPONSE_BYTES) {
          rejectLargeResponse();
          return;
        }
        chunks.push(chunk);
      });
      incoming.once('end', () => resolve(Buffer.concat(chunks, bytes).toString('utf8')));
    });
    outgoing.on('error', handleError);
    outgoing.end(body);
  });
}

export async function generateLocalImage(config, { title, caption, visualPrompt }, signal) {
  const body = await requestImage(config, visualPrompt, signal);
  let encoded;
  try {
    encoded = JSON.parse(body)?.data?.[0]?.b64_json;
  } catch {
    throw new BridgeError(502, 'The local image generator sent invalid JSON.');
  }
  if (typeof encoded !== 'string') {
    throw new BridgeError(502, 'The image generator must return the generated image as data[0].b64_json.');
  }
  return { title, caption, imageDataUrl: decodeGeneratedImage(encoded) };
}
