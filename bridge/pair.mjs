import { createRequire } from 'node:module';
import { fork, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline';

const token = process.env.MEME_BRIDGE_TOKEN || randomBytes(24).toString('base64url');
const port = Number(process.env.MEME_BRIDGE_PORT || 4317);
if (!/^[A-Za-z0-9_-]{24,128}$/.test(token) || !Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('Check MEME_BRIDGE_TOKEN and MEME_BRIDGE_PORT in the bridge settings.');
  process.exit(1);
}

const children = [];
let stopping = false;
const deadline = setTimeout(() => stop(1, 'Pairing setup timed out. Check that Tailcat can reach its relay.'), 60_000);
function stop(code, message) {
  if (stopping) return;
  stopping = true;
  clearTimeout(deadline);
  if (message) console.error(message);
  process.exitCode = code;
  for (const child of children) child.kill('SIGTERM');
  setTimeout(() => {
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
  }, 3000).unref();
}

function watch(child, name) {
  children.push(child);
  child.once('error', error => stop(1, error.code === 'ENOENT'
    ? `${name} is missing. Install it and make it available on PATH.`
    : `Could not start ${name}.`));
  child.once('exit', () => stop(1, `${name} stopped. Run the pairing command again to reconnect.`));
  return child;
}

for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => stop(0));

const bridge = watch(fork(new URL('./server.mjs', import.meta.url), [], {
  execArgv: [],
  env: { ...process.env, MEME_BRIDGE_HOST: '127.0.0.1', MEME_BRIDGE_PORT: String(port), MEME_BRIDGE_TOKEN: token },
  stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
}), 'Meme Mixer bridge');

bridge.once('message', message => {
  if (stopping || message?.ready !== true) return;
  const tailcatEnv = { ...process.env };
  delete tailcatEnv.MEME_BRIDGE_TOKEN;
  delete tailcatEnv.TAILCAT_ADDR_FILE;
  const relay = watch(spawn('tailcat', ['serve', '--key=new', '--json', String(port)], {
    env: tailcatEnv,
    stdio: ['ignore', 'pipe', 'ignore'],
  }), 'Tailcat');

  const lines = createInterface({ input: relay.stdout });
  lines.on('line', line => {
    const match = /^\s*\{\s*"listenAddr"\s*:\s*"(tc[A-Za-z0-9_-]{8,4094})"\s*\}\s*$/.exec(line);
    if (!match || stopping) return;
    clearTimeout(deadline);
    lines.close();
    console.log('Paste this code into Connect agent → Tailcat on your phone:');
    const code = 'mm1.' + match[1] + '.' + token;
    console.log(code);
    if (process.stdout.isTTY || process.argv.includes('--qr')) {
      try {
        const qr = createRequire(import.meta.url)('qrcode-terminal');
        console.log('Or scan this private QR in Meme Mixer:');
        qr.generate(code, { small: true });
      } catch {
        console.log('QR unavailable. Use the code above or install the dependencies in bridge/.');
      }
    }
    console.log('Keep this terminal open. The pairing code is private.');
  });
});
