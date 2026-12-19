const { app, BrowserWindow, Tray, Menu, nativeImage, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');

let mainWindow = null;
let tray = null;
let isQuitting = false;

function getAutoStartEnabled() {
  try {
    return Boolean(app.getLoginItemSettings().openAtLogin);
  } catch (_) {
    return false;
  }
}

function setAutoStartEnabled(enabled) {
  try {
    app.setLoginItemSettings({
      openAtLogin: Boolean(enabled),
      path: process.execPath
    });
  } catch (_) {}
}

function createWindow() {
  const iconPath = path.join(__dirname, 'icon.ico');

  mainWindow = new BrowserWindow({
    width: 480,
    height: 680,
    minWidth: 320,
    minHeight: 320,
    resizable: true,
    frame: false,
    transparent: false,
    backgroundColor: '#121417',
    autoHideMenuBar: true,
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.js')
    }
  });

  mainWindow.loadFile(path.join(__dirname, 'index.html'));

  mainWindow.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault();
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('flush-before-close');
        setTimeout(() => {
          isQuitting = true;
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.close();
          }
        }, 120);
      }
    }
  });
}

ipcMain.on('window-control', (_event, action) => {
  if (!mainWindow) return;
  if (action === 'minimize') mainWindow.minimize();
  else if (action === 'toggle-maximize') {
    mainWindow.isMaximized() ? mainWindow.unmaximize() : mainWindow.maximize();
  } else if (action === 'close') mainWindow.close();
});

ipcMain.on('save-and-close-now', (_event, payload) => {
  try {
    if (payload && typeof payload === 'string') {
      const backupPath = path.join(app.getPath('userData'), 'pano-backup.json');
      fs.writeFileSync(backupPath, payload, 'utf8');
    }
  } catch (_) {}
  isQuitting = true;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.destroy();
  }
  app.quit();
});

ipcMain.handle('get-auto-start', () => getAutoStartEnabled());
ipcMain.on('set-auto-start', (_event, enabled) => setAutoStartEnabled(Boolean(enabled)));

function createTray() {
  const iconPath = path.join(__dirname, 'icon.ico');
  const icon = fs.existsSync(iconPath) ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty();

  tray = new Tray(icon);
  tray.setToolTip('Hatırlatıcı Pano');
  tray.setContextMenu(Menu.fromTemplate([
    {
      label: 'Panoyu Göster',
      click: () => {
        if (mainWindow) {
          mainWindow.show();
          mainWindow.focus();
        }
      }
    },
    { type: 'separator' },
    {
      label: 'Çıkış',
      click: () => {
        isQuitting = true;
        app.quit();
      }
    }
  ]));

  tray.on('click', () => {
    if (mainWindow) {
      mainWindow.isVisible() ? mainWindow.hide() : mainWindow.show();
    }
  });
}

function isFirstRunForAutoStart() {
  try {
    const marker = path.join(app.getPath('userData'), 'autostart-initialized.flag');
    if (!fs.existsSync(marker)) {
      fs.writeFileSync(marker, '1', 'utf8');
      return true;
    }
    return false;
  } catch (_) {
    return false;
  }
}

app.whenReady().then(() => {
  if (!app.getLoginItemSettings().wasOpenedAtLogin && isFirstRunForAutoStart()) {
    setAutoStartEnabled(true);
  }
  createWindow();
  createTray();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
