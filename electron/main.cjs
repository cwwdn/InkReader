const { app, BrowserWindow, ipcMain, dialog, shell, Menu, Tray, nativeImage, globalShortcut, screen } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');

// 便携版必须使用独立 userData，否则会与安装版争抢单实例锁导致其中一个"打不开"
const portableDir = process.env.PORTABLE_EXECUTABLE_DIR;
if (portableDir) {
  app.setPath('userData', path.join(portableDir, 'data', 'userdata'));
}

// 便携版书库放在 exe 同目录 data/；安装版放在 %APPDATA%/inkreader/library
const dataDir = portableDir
  ? path.join(portableDir, 'data')
  : path.join(app.getPath('userData'), 'library');

const stateFile = path.join(dataDir, 'desktop-state.json');

let mainWindow = null;
let tray = null;
let serverPort = null;
let closeToTray = false;
let isQuitting = false;
const windows = new Map(); // win.id -> { win, meta }

function loadDesktopState() {
  try {
    const raw = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    if (raw && typeof raw === 'object') closeToTray = !!raw.closeToTray;
  } catch (_) { /* 首次运行或文件损坏 */ }
}
function saveDesktopState(patch) {
  try {
    const prev = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : {};
    const next = Object.assign({}, prev, patch);
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(stateFile, JSON.stringify(next), 'utf8');
  } catch (_) { /* 忽略持久化失败 */ }
}

function appUrl(bookId) {
  const base = `http://127.0.0.1:${serverPort}/`;
  return bookId ? `${base}?book=${encodeURIComponent(bookId)}` : base;
}

function createWindow(opts = {}) {
  const win = new BrowserWindow({
    width: opts.width || 1280,
    height: opts.height || 820,
    minWidth: 860,
    minHeight: 580,
    title: '墨阅 · 电子书阅读器',
    backgroundColor: '#f5f3ee',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  const meta = { alwaysOnTop: false, mini: false, prevBounds: null, prevAlwaysOnTop: false };
  windows.set(win.id, { win, meta });

  win.once('ready-to-show', () => win.show());
  win.loadURL(appUrl(opts.bookId));

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(`http://127.0.0.1:${serverPort}/`)) {
      createWindow({ bookId: null });
    } else {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  win.on('close', (e) => {
    if (!isQuitting && closeToTray && win === mainWindow) {
      e.preventDefault();
      win.hide();
    }
  });
  win.on('closed', () => {
    windows.delete(win.id);
    if (win === mainWindow) mainWindow = null;
  });

  // 对照阅读分屏：opener 占左半屏，新窗口占右半屏
  if (opts.tile) {
    try {
      const ref = opts.opener && !opts.opener.isDestroyed() ? opts.opener : win;
      const wa = screen.getDisplayMatching(ref.getBounds()).workArea;
      const half = Math.round(wa.width / 2);
      const h = Math.max(600, wa.height - 60);
      const y = wa.y + 30;
      if (opts.opener && !opts.opener.isDestroyed()) {
        opts.opener.setBounds({ x: wa.x, y, width: half, height: h });
      }
      win.setBounds({ x: wa.x + half, y, width: wa.width - half, height: h });
    } catch (_) { /* 定位失败时保持默认窗口尺寸 */ }
  }

  return win;
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    mainWindow = createWindow({});
    return mainWindow;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  return mainWindow;
}

function createTray() {
  const iconIco = path.join(__dirname, '..', 'assets', 'icon.ico');
  const iconPng = path.join(__dirname, '..', 'assets', 'icon.png');
  let icon = nativeImage.createEmpty();
  try {
    if (fs.existsSync(iconIco)) icon = nativeImage.createFromPath(iconIco);
    else if (fs.existsSync(iconPng)) icon = nativeImage.createFromPath(iconPng);
  } catch (_) {}
  try {
    tray = new Tray(icon);
    tray.setToolTip('墨阅 · 电子书阅读器');
    const menu = Menu.buildFromTemplate([
      { label: '显示主窗口', click: () => showMainWindow() },
      { label: '新建窗口', click: () => createWindow({}) },
      { type: 'separator' },
      { label: '退出墨阅', click: () => { isQuitting = true; app.quit(); } }
    ]);
    tray.setContextMenu(menu);
    tray.on('click', () => showMainWindow());
    tray.on('double-click', () => showMainWindow());
  } catch (err) {
    console.warn('[墨阅] 创建托盘图标失败：', err && err.message);
    tray = null;
  }
}

function windowOf(event) {
  return BrowserWindow.fromWebContents(event.sender);
}

function registerIpc() {
  ipcMain.handle('dialog:pick-directory', async (event, defaultPath) => {
    const parent = windowOf(event) || mainWindow;
    const opts = {
      title: '选择电子书目录',
      properties: ['openDirectory']
    };
    try {
      if (typeof defaultPath === 'string' && defaultPath && fs.statSync(defaultPath).isDirectory()) opts.defaultPath = defaultPath;
    } catch (_) { /* 无效起始目录时保持系统默认 */ }
    const res = await dialog.showOpenDialog(parent, opts);
    return res.canceled ? null : res.filePaths[0];
  });

  ipcMain.handle('dialog:pick-files', async (event, defaultPath) => {
    const parent = windowOf(event) || mainWindow;
    const opts = {
      title: '选择电子书文件',
      properties: ['openFile', 'multiSelections'],
      filters: [{
        name: '电子书',
        extensions: ['epub', 'pdf', 'mobi', 'azw', 'azw3', 'txt', 'md', 'fb2', 'zip', 'cbz', 'cbr', 'html', 'htm']
      }]
    };
    try {
      if (typeof defaultPath === 'string' && defaultPath && fs.statSync(defaultPath).isDirectory()) opts.defaultPath = defaultPath;
    } catch (_) { /* 无效起始目录时保持系统默认 */ }
    const res = await dialog.showOpenDialog(parent, opts);
    return res.canceled ? [] : res.filePaths;
  });

  ipcMain.handle('app:info', () => ({
    version: app.getVersion(),
    dataDir,
    port: serverPort
  }));

  ipcMain.handle('window:open', (event, bookId, opts) => {
    const opener = windowOf(event);
    createWindow({ bookId: bookId || null, tile: !!(opts && opts.tile), opener });
    return true;
  });

  ipcMain.handle('app:set-close-to-tray', (_event, flag) => {
    closeToTray = !!flag;
    saveDesktopState({ closeToTray });
    return closeToTray;
  });

  ipcMain.handle('window:set-always-on-top', (event, flag) => {
    const win = windowOf(event);
    if (!win) return false;
    const entry = windows.get(win.id);
    const on = !!flag;
    if (entry) entry.meta.alwaysOnTop = on;
    win.setAlwaysOnTop(on || !!(entry && entry.meta.mini));
    return on;
  });

  ipcMain.handle('window:set-mini', (event, flag) => {
    const win = windowOf(event);
    if (!win) return false;
    const entry = windows.get(win.id);
    if (!entry) return false;
    const on = !!flag;
    if (on) {
      if (!entry.meta.mini) {
        entry.meta.prevBounds = win.getBounds();
        entry.meta.prevAlwaysOnTop = win.isAlwaysOnTop();
      }
      entry.meta.mini = true;
      try { win.setResizable(false); } catch (_) {}
      try { win.setMinimumSize(320, 420); } catch (_) {}
      win.setBounds({ x: win.getBounds().x, y: win.getBounds().y, width: 420, height: 580 });
      win.setAlwaysOnTop(true);
      win.show();
      win.focus();
    } else {
      entry.meta.mini = false;
      try { win.setMinimumSize(860, 580); } catch (_) {}
      try { win.setResizable(true); } catch (_) {}
      win.setAlwaysOnTop(!!entry.meta.alwaysOnTop);
      if (entry.meta.prevBounds) {
        const b = entry.meta.prevBounds;
        win.setBounds({ x: b.x, y: b.y, width: Math.max(860, b.width), height: Math.max(580, b.height) });
      }
    }
    return on;
  });

  ipcMain.handle('window:state', (event) => {
    const win = windowOf(event);
    if (!win) return { alwaysOnTop: false, mini: false };
    const entry = windows.get(win.id);
    return {
      alwaysOnTop: win.isAlwaysOnTop(),
      mini: !!(entry && entry.meta.mini)
    };
  });
}

// 单实例锁：避免重复打开同一份书库
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    } else if (app.isReady()) {
      showMainWindow();
    }
  });

  app.whenReady().then(async () => {
    try {
      loadDesktopState();
      Menu.setApplicationMenu(null);

      const serverEntry = pathToFileURL(path.join(__dirname, '..', 'server.js')).href;
      const { startServer } = await import(serverEntry);
      const { port } = await startServer({ port: 0, dataDir });
      serverPort = port;

      registerIpc();
      createTray();
      mainWindow = createWindow({});

      try {
        globalShortcut.register('CommandOrControl+Alt+Shift+I', () => {
          if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized()) {
            mainWindow.hide();
          } else {
            showMainWindow();
          }
        });
      } catch (err) {
        console.warn('[墨阅] 注册全局快捷键失败：', err && err.message);
      }
    } catch (err) {
      const stack = (err && err.stack) || String(err);
      console.error('[墨阅启动失败]', stack);
      try {
        fs.mkdirSync(dataDir, { recursive: true });
        fs.appendFileSync(path.join(dataDir, 'launcher-error.log'), `[${new Date().toISOString()}]\n${stack}\n\n`);
      } catch (_) {}
      dialog.showErrorBox('墨阅启动失败', String((err && err.message) || err));
      app.quit();
    }
  });

  app.on('before-quit', () => {
    isQuitting = true;
    try { globalShortcut.unregisterAll(); } catch (_) {}
    try { if (tray) tray.destroy(); } catch (_) {}
  });

  app.on('window-all-closed', () => {
    if (!closeToTray) app.quit();
  });
}
