const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron');
const { mkdirSync } = require('node:fs');
const path = require('node:path');
const { games, validateFolder, install } = require('./installer');
const { findSteamGame } = require('./steam');
const { createGameShortcut } = require('./shortcut');

app.setName('Rockstar Re-Patch');

if (process.env.PORTABLE_EXECUTABLE_FILE) {
  // Keep the Electron profile in Windows Temp and retain the single-instance lock.
  const profile = path.join(app.getPath('temp'), 'Rockstar-Re-Patch-Portable');
  mkdirSync(profile, { recursive: true });
  app.setPath('userData', profile);
  app.setPath('sessionData', profile);
}

let selection;
let busy = false;

ipcMain.handle('window:action', (event, action) => {
  const window = BrowserWindow.fromWebContents(event.sender);
  if (!window) return;
  switch (action) {
    case 'minimize':
      window.minimize();
      break;
    case 'toggle-maximize':
      if (window.isMaximized()) window.unmaximize();
      else window.maximize();
      break;
    case 'close':
      window.close();
      break;
  }
});

ipcMain.handle('patch:detect', async (_, id) => {
  if (busy || !Object.hasOwn(games, id)) return {};
  selection = undefined;
  const folder = await findSteamGame(games[id]);
  if (folder) selection = { id, folder };
  return { folder };
});

ipcMain.handle('patch:choose', async (event, id) => {
  if (busy || !Object.hasOwn(games, id)) return { error: 'Không thể chọn thư mục lúc này.' };
  selection = undefined;
  const result = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), {
    title: 'Chọn thư mục cài game',
    properties: ['openDirectory'],
  });
  if (result.canceled) return {};
  try {
    const folder = await validateFolder(games[id], result.filePaths[0]);
    selection = { id, folder };
    return { folder };
  } catch (error) {
    return { error: error.message };
  }
});

async function desktopShortcut(game, folder) {
  const publicDesktop = process.env.PUBLIC && path.join(process.env.PUBLIC, 'Desktop');
  try {
    const shortcut = await createGameShortcut(game, folder, app.getPath('desktop'), shell, publicDesktop);
    return { shortcut };
  } catch (error) {
    return { shortcutError: error.message };
  }
}

ipcMain.handle('patch:shortcut', async (_, id) => {
  if (busy || selection?.id !== id) return { shortcutError: 'Hãy chọn đúng thư mục game.' };
  busy = true;
  try {
    return await desktopShortcut(games[id], selection.folder);
  } finally {
    busy = false;
  }
});

ipcMain.handle('patch:install', async (event, id) => {
  if (busy || !selection || selection.id !== id) return { error: 'Hãy chọn đúng thư mục game.' };
  busy = true;
  try {
    const game = games[id];
    const { folder } = selection;
    const count = await install(game, folder, (status, percent) => {
      if (!event.sender.isDestroyed()) event.sender.send('patch:progress', status, percent);
    });
    return { count, ...await desktopShortcut(game, folder) };
  } catch (error) {
    return { error: error.message };
  } finally {
    busy = false;
  }
});

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const [window] = BrowserWindow.getAllWindows();
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  app.whenReady().then(() => {
    const window = new BrowserWindow({
      width: 920, height: 710, minWidth: 480, minHeight: 620,
      frame: false, backgroundColor: '#151412', autoHideMenuBar: true,
      icon: path.join(__dirname, 'assets', 'repatch.png'),
      webPreferences: { preload: path.join(__dirname, 'preload.js'), sandbox: true },
    });
    const sendWindowState = () => {
      if (!window.webContents.isDestroyed()) {
        window.webContents.send('window:maximized', window.isMaximized());
      }
    };
    window.on('maximize', sendWindowState);
    window.on('unmaximize', sendWindowState);
    window.webContents.on('did-finish-load', sendWindowState);
    window.on('close', event => {
      if (busy) {
        event.preventDefault();
        dialog.showMessageBoxSync(window, { message: 'Hãy chờ quá trình cài đặt kết thúc.' });
      }
    });
    window.loadFile('index.html');
  });
  app.on('window-all-closed', () => app.quit());
}
