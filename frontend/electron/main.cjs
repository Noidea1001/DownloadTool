const {
  app,
  BrowserWindow,
  ipcMain,
  dialog,
  shell,
  session,
  desktopCapturer,
} = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const { spawn } = require('child_process');

const BACKEND_PORT = Number(process.env.OMNICUT_BACKEND_PORT || 18765);
const BACKEND_HEALTH_URL = `http://127.0.0.1:${BACKEND_PORT}/api/health`;

let mainWindow = null;
let backendProcess = null;
let preferredCaptureSourceId = null;

function checkBackendAlive() {
  return new Promise((resolve) => {
    const req = http.get(BACKEND_HEALTH_URL, (res) => {
      let raw = '';
      res.on('data', (chunk) => {
        raw += chunk;
      });
      res.on('end', () => {
        if (res.statusCode !== 200) {
          resolve(false);
          return;
        }
        try {
          const parsed = JSON.parse(raw);
          resolve(parsed?.app_name === 'OmniCut Local Engine');
        } catch {
          resolve(false);
        }
      });
    });
    req.on('error', () => resolve(false));
    req.setTimeout(1200, () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function ensureBackendRunning() {
  const alreadyUp = await checkBackendAlive();
  if (alreadyUp) {
    console.log('[OmniCut] Connected to running local FastAPI backend on port', BACKEND_PORT);
    return;
  }

  const packagedBackendDir = path.join(process.resourcesPath || '', 'backend');
  const repoRoot = path.resolve(__dirname, '..', '..');
  const devBackendDir = path.join(repoRoot, 'backend');
  const backendDir =
    app.isPackaged && fs.existsSync(packagedBackendDir) ? packagedBackendDir : devBackendDir;

  const venvPythonWin = path.join(backendDir, '.venv', 'Scripts', 'python.exe');
  const venvPythonPosix = path.join(backendDir, '.venv', 'bin', 'python');

  let pythonExe = 'python';
  if (fs.existsSync(venvPythonWin)) {
    pythonExe = venvPythonWin;
  } else if (fs.existsSync(venvPythonPosix)) {
    pythonExe = venvPythonPosix;
  }

  const spawnEnv = { ...process.env };
  if (app.isPackaged && !spawnEnv.OMNICUT_WORKSPACE) {
    spawnEnv.OMNICUT_WORKSPACE = path.join(app.getPath('userData'), 'workspace');
  }

  console.log('[OmniCut] Spawning local FastAPI engine using:', pythonExe);
  backendProcess = spawn(
    pythonExe,
    ['-m', 'uvicorn', 'main:app', '--host', '127.0.0.1', '--port', String(BACKEND_PORT)],
    {
      cwd: backendDir,
      env: spawnEnv,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );

  backendProcess.stdout.on('data', (chunk) => {
    process.stdout.write(`[Backend] ${chunk}`);
  });
  backendProcess.stderr.on('data', (chunk) => {
    process.stderr.write(`[Backend] ${chunk}`);
  });
  backendProcess.on('exit', (code) => {
    console.log('[OmniCut] Backend process exited with code', code);
    backendProcess = null;
  });

  // Poll up to 8 seconds so initial health checks succeed right away
  for (let i = 0; i < 20; i++) {
    const ready = await checkBackendAlive();
    if (ready) break;
    await new Promise((r) => setTimeout(r, 400));
  }
}

function stopBackendProcess() {
  if (!backendProcess) return;
  try {
    if (process.platform === 'win32' && backendProcess.pid) {
      spawn('taskkill', ['/pid', String(backendProcess.pid), '/f', '/t'], { windowsHide: true });
    } else {
      backendProcess.kill('SIGTERM');
    }
  } catch (err) {
    console.error('[OmniCut] Error stopping backend process:', err);
  }
  backendProcess = null;
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1080,
    minHeight: 700,
    backgroundColor: '#0e1015',
    title: 'OmniCut',
    titleBarStyle: process.platform === 'win32' ? 'hidden' : 'default',
    titleBarOverlay:
      process.platform === 'win32'
        ? {
            color: '#12151c',
            symbolColor: '#9ca3af',
            height: 40,
          }
        : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  const devUrl = process.env.ELECTRON_DEV_URL;
  if (devUrl) {
    mainWindow.loadURL(devUrl);
  } else {
    mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });
}

// IPC Desktop Integration
ipcMain.handle('omnicut:setTitleBarOverlay', (_event, options) => {
  if (!mainWindow || process.platform !== 'win32') return false;
  try {
    if (typeof mainWindow.setTitleBarOverlay === 'function') {
      mainWindow.setTitleBarOverlay({
        color: options?.color || '#12151c',
        symbolColor: options?.symbolColor || '#9ca3af',
        height: 40,
      });
    }
    if (options?.bgColor) {
      mainWindow.setBackgroundColor(options.bgColor);
    }
    return true;
  } catch {
    return false;
  }
});

ipcMain.handle('omnicut:selectDirectory', async (_event, defaultPath) => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Select Output Folder',
    defaultPath: defaultPath || undefined,
    properties: ['openDirectory', 'createDirectory'],
  });
  if (result.canceled || !result.filePaths.length) return null;
  return result.filePaths[0];
});

ipcMain.handle('omnicut:selectMediaFiles', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Import Local Media into Media Bin',
    properties: ['openFile', 'multiSelections'],
    filters: [
      {
        name: 'Media Files',
        extensions: [
          'mp4',
          'mkv',
          'mov',
          'webm',
          'avi',
          'mp3',
          'wav',
          'm4a',
          'aac',
          'flac',
          'ogg',
          'png',
          'jpg',
          'jpeg',
          'webp',
        ],
      },
    ],
  });
  if (result.canceled) return [];
  return result.filePaths;
});

ipcMain.handle('omnicut:revealInExplorer', async (_event, targetPath) => {
  if (!targetPath) return false;
  try {
    if (fs.existsSync(targetPath)) {
      const stat = fs.statSync(targetPath);
      if (stat.isDirectory()) {
        await shell.openPath(targetPath);
      } else {
        shell.showItemInFolder(targetPath);
      }
      return true;
    }
  } catch (err) {
    console.error('[OmniCut] Failed to reveal path:', err);
  }
  return false;
});

ipcMain.handle('omnicut:listCaptureSources', async () => {
  try {
    const sources = await desktopCapturer.getSources({
      types: ['screen', 'window'],
      thumbnailSize: { width: 320, height: 180 },
    });
    return sources.map((s) => ({
      id: s.id,
      name: s.name,
      kind: s.id.startsWith('screen:') ? 'screen' : 'window',
      thumbnailDataUrl: s.thumbnail ? s.thumbnail.toDataURL() : null,
    }));
  } catch (err) {
    console.error('[OmniCut] Failed to enumerate capture sources:', err);
    return [];
  }
});

ipcMain.handle('omnicut:setPreferredCaptureSource', (_event, sourceId) => {
  preferredCaptureSourceId = sourceId || null;
  return true;
});

app.whenReady().then(async () => {
  if (session?.defaultSession?.setDisplayMediaRequestHandler) {
    session.defaultSession.setDisplayMediaRequestHandler(async (_request, callback) => {
      try {
        const sources = await desktopCapturer.getSources({ types: ['screen', 'window'] });
        if (!sources || sources.length === 0) {
          callback({});
          return;
        }
        const chosen =
          (preferredCaptureSourceId &&
            sources.find((s) => s.id === preferredCaptureSourceId)) ||
          sources[0];
        callback({
          video: chosen,
          audio: process.platform === 'win32' ? 'loopback' : undefined,
        });
      } catch (err) {
        console.error('[OmniCut] setDisplayMediaRequestHandler error:', err);
        callback({});
      }
    });
  }

  await ensureBackendRunning();
  createMainWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on('window-all-closed', () => {
  stopBackendProcess();
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('will-quit', () => {
  stopBackendProcess();
});
