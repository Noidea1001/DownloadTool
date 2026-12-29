import net from 'node:net';
import http from 'node:http';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendDir = path.resolve(__dirname, '..');

function isPortFree(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.on('error', () => resolve(false));
    server.listen({ host: '127.0.0.1', port }, () => {
      server.close(() => resolve(true));
    });
  });
}

async function findFreePort(startPort) {
  for (let port = startPort; port < startPort + 50; port++) {
    if (await isPortFree(port)) return port;
  }
  throw new Error(`No free port found near ${startPort}`);
}

function checkOmniCutViteReady(port) {
  return new Promise((resolve) => {
    const req = http.get(`http://127.0.0.1:${port}/`, (res) => {
      let body = '';
      res.on('data', (chunk) => {
        body += chunk;
      });
      res.on('end', () => {
        resolve(res.statusCode === 200 && body.includes('<title>OmniCut</title>'));
      });
    });
    req.on('error', () => resolve(false));
    req.setTimeout(1000, () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function main() {
  const vitePort = await findFreePort(15730);
  const backendPort = await findFreePort(18765);

  console.log(`[OmniCut] Starting Vite on http://127.0.0.1:${vitePort} (Backend port ${backendPort})`);

  const isWin = process.platform === 'win32';
  const npxBin = isWin ? 'npx.cmd' : 'npx';

  const env = {
    ...process.env,
    VITE_OMNICUT_API_PORT: String(backendPort),
    OMNICUT_BACKEND_PORT: String(backendPort),
    ELECTRON_DEV_URL: `http://127.0.0.1:${vitePort}`,
  };

  const viteProc = spawn(
    npxBin,
    ['vite', '--host', '127.0.0.1', '--port', String(vitePort), '--strictPort'],
    {
      cwd: frontendDir,
      env,
      stdio: 'inherit',
      shell: isWin,
    }
  );

  let ready = false;
  for (let i = 0; i < 60; i++) {
    if (await checkOmniCutViteReady(vitePort)) {
      ready = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 250));
  }

  if (!ready) {
    console.error('[OmniCut] Vite dev server failed to start in time.');
    viteProc.kill();
    process.exit(1);
  }

  const electronProc = spawn(npxBin, ['electron', './electron/main.cjs'], {
    cwd: frontendDir,
    env,
    stdio: 'inherit',
    shell: isWin,
  });

  const cleanup = () => {
    try {
      if (isWin && viteProc.pid) {
        spawn('taskkill', ['/pid', String(viteProc.pid), '/f', '/t'], { windowsHide: true });
      } else {
        viteProc.kill('SIGTERM');
      }
    } catch {
      // ignore
    }
  };

  electronProc.on('exit', (code) => {
    cleanup();
    process.exit(code ?? 0);
  });

  process.on('SIGINT', () => {
    cleanup();
    process.exit(0);
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
