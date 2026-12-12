import { BridgeError } from './agents.mjs';

export const MAX_GENERATED_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_ENCODED_BYTES = Math.ceil(MAX_GENERATED_IMAGE_BYTES / 3) * 4;
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export function imageMimeType(bytes) {
  if (bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return 'image/png';
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' &&
      bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

export function generatedImageDataUrl(bytes) {
  if (bytes.length > MAX_GENERATED_IMAGE_BYTES) {
    throw new BridgeError(502, 'The image generator returned an image larger than 5 MiB.');
  }
  const type = imageMimeType(bytes);
  if (!type) throw new BridgeError(502, 'The image generator did not return a PNG, JPEG or WebP image.');
  return 'data:' + type + ';base64,' + bytes.toString('base64');
}

export function decodeGeneratedImage(base64) {
  if (typeof base64 !== 'string' || base64.length % 4 !== 0 ||
      base64.length > MAX_ENCODED_BYTES || !/^[a-z0-9+/]+={0,2}$/i.test(base64)) {
    throw new BridgeError(502, 'The image generator returned invalid or oversized image data.');
  }
  return generatedImageDataUrl(Buffer.from(base64, 'base64'));
}
