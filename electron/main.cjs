const { app, BrowserWindow, ipcMain, shell } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');

let mainWindow = null;
let serverProcess = null;
let serverPort = 3000;
let dataDir = '';

function findFreePort(preferred = 3000) {
  return new Promise((resolve) => {
    const tester = net.createServer();
    tester.once('error', () => {
      const fallback = net.createServer();
      fallback.once('listening', () => {
        const addr = fallback.address();
        const port = addr && typeof addr === 'object' ? addr.port : 3417;
        fallback.close(() => resolve(port));
      });
      fallback.listen(0, '127.0.0.1');
    });
    tester.once('listening', () => {
      tester.close(() => resolve(preferred));
    });
    tester.listen(preferred, '127.0.0.1');
  });
}

function waitForHealth(port, timeoutMs = 20000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const check = () => {
      const req = http.get(`http://127.0.0.1:${port}/api/health`, (res) => {
        res.resume();
        if (res.statusCode === 200) {
          resolve();
        } else if (Date.now() - started > timeoutMs) {
          reject(new Error(`Server responded with ${res.statusCode}`));
        } else {
          setTimeout(check, 250);
        }
      });
      req.on('error', () => {
        if (Date.now() - started > timeoutMs) {
          reject(new Error('Timed out waiting for local Sales Agent server.'));
        } else {
          setTimeout(check, 250);
        }
      });
    };
    check();
  });
}

function loadDotEnvIntoObject(filePath, targetEnv) {
  if (!fs.existsSync(filePath)) return;
  try {
    const content = fs.readFileSync(filePath, 'utf8');
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eqIdx = line.indexOf('=');
      if (eqIdx <= 0) continue;
      const key = line.slice(0, eqIdx).trim();
      let val = line.slice(eqIdx + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
        (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
      ) {
        val = val.slice(1, -1);
      }
      if (!targetEnv[key]) {
        targetEnv[key] = val;
      }
    }
  } catch {
    // Ignore unreadable .env files
  }
}

function ensureUserEnvFile(appRoot, userDataDir) {
  const targetEnv = path.join(userDataDir, '.env');
  if (fs.existsSync(targetEnv)) return targetEnv;
  try {
    fs.mkdirSync(userDataDir, { recursive: true });
    const bundledEnvPath = process.resourcesPath ? path.join(process.resourcesPath, '.env') : '';
    const templatePath = path.join(appRoot, '.env.example');
    const sourcePath =
      bundledEnvPath && fs.existsSync(bundledEnvPath) ? bundledEnvPath : templatePath;
    if (sourcePath && fs.existsSync(sourcePath)) {
      fs.copyFileSync(sourcePath, targetEnv);
    }
  } catch {
    // Ignore copy errors if folder is read-only
  }
  return targetEnv;
}

async function startEmbeddedServer() {
  const userDataDir = app.getPath('userData');
  dataDir = path.join(userDataDir, 'SalesAgentData');
  fs.mkdirSync(path.join(dataDir, 'pglite'), { recursive: true });
  fs.mkdirSync(path.join(dataDir, 'files'), { recursive: true });

  serverPort = await findFreePort(3000);
  const appRoot = app.getAppPath();
  const distDir = path.join(appRoot, 'dist');
  const serverEntry = path.join(appRoot, 'dist-server', 'server.mjs');
  const userEnvPath = ensureUserEnvFile(appRoot, userDataDir);
  const portableEnvPath = path.join(path.dirname(process.execPath), '.env');
  const bundledEnvPath = process.resourcesPath ? path.join(process.resourcesPath, '.env') : '';

  const env = {
    ...process.env,
    NODE_ENV: 'production',
    PORT: String(serverPort),
    SALES_AGENT_BIND_HOST: '127.0.0.1',
    SALES_AGENT_DESKTOP: '1',
    SALES_AGENT_DATA_DIR: dataDir,
    SALES_AGENT_DIST_DIR: distDir,
    ELECTRON_RUN_AS_NODE: '1',
  };

  // Priority: (1) portable .env beside .exe, (2) AppData/.env, (3) private build resources/.env, (4) working dir .env
  loadDotEnvIntoObject(portableEnvPath, env);
  loadDotEnvIntoObject(userEnvPath, env);
  if (bundledEnvPath) {
    loadDotEnvIntoObject(bundledEnvPath, env);
  }
  loadDotEnvIntoObject(path.join(process.cwd(), '.env'), env);

  const errorLogPath = path.join(dataDir, 'server-error.log');
  let errFd = 'ignore';
  try {
    errFd = fs.openSync(errorLogPath, 'a');
  } catch {
    errFd = 'ignore';
  }

  serverProcess = spawn(process.execPath, [serverEntry], {
    cwd: dataDir,
    env,
    stdio: ['ignore', 'ignore', errFd],
    windowsHide: true,
  });

  if (typeof errFd === 'number') {
    fs.closeSync(errFd);
  }

  await waitForHealth(serverPort);
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    title: 'Sales Agent',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  // Open external links safely in default system browser
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.loadURL(`http://127.0.0.1:${serverPort}`);

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

ipcMain.handle('sales-agent:open-data-folder', async () => {
  if (dataDir && fs.existsSync(dataDir)) {
    await shell.openPath(dataDir);
  }
});

app.whenReady().then(async () => {
  try {
    await startEmbeddedServer();
    createWindow();
  } catch (err) {
    console.error('Failed to start Sales Agent desktop server:', err);
    app.quit();
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('before-quit', () => {
  if (serverProcess) {
    serverProcess.kill();
    serverProcess = null;
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
