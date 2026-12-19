const { app, BrowserWindow, Tray, Menu, nativeImage, ipcMain, Notification, screen } = require('electron');
const path = require('path');
const fs = require('fs');

let mainWindow = null;
let alertWindow = null;
let tray = null;
let isQuitting = false;
let lastKnownState = null;
let saveBoundsTimer = null;
const triggeredDueKeys = new Set();

function getBackupFilePath() {
  return path.join(app.getPath('userData'), 'pano-backup.json');
}

function getBoundsFilePath() {
  return path.join(app.getPath('userData'), 'window-bounds.json');
}

function isValidBounds(bounds) {
  if (!bounds || typeof bounds !== 'object') return false;
  const { x, y, width, height } = bounds;
  if (typeof width !== 'number' || typeof height !== 'number') return false;
  if (width < 320 || height < 320) return false;
  if (typeof x !== 'number' || typeof y !== 'number') return false;
  if (Number.isNaN(x) || Number.isNaN(y) || Number.isNaN(width) || Number.isNaN(height)) return false;

  // Kaydedilen pencere görünür ekran alanlarından en az birinin içinde mi kontrol et
  const displays = screen.getAllDisplays();
  const centerX = x + width / 2;
  const centerY = y + height / 2;
  return displays.some((display) => {
    const area = display.workArea;
    return (
      centerX >= area.x - 40 &&
      centerX <= area.x + area.width + 40 &&
      centerY >= area.y - 40 &&
      centerY <= area.y + area.height + 40
    );
  });
}

function readWindowBounds() {
  try {
    const boundsPath = getBoundsFilePath();
    if (!fs.existsSync(boundsPath)) return null;
    const raw = fs.readFileSync(boundsPath, 'utf8');
    const parsed = JSON.parse(raw);
    return isValidBounds(parsed) ? parsed : null;
  } catch (_) {
    return null;
  }
}

function writeWindowBounds() {
  try {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) return;
    const bounds = mainWindow.getNormalBounds ? mainWindow.getNormalBounds() : mainWindow.getBounds();
    if (!isValidBounds(bounds)) return;
    fs.writeFileSync(
      getBoundsFilePath(),
      JSON.stringify({
        x: Math.round(bounds.x),
        y: Math.round(bounds.y),
        width: Math.round(bounds.width),
        height: Math.round(bounds.height)
      }),
      'utf8'
    );
  } catch (_) {}
}

function scheduleSaveWindowBounds() {
  if (saveBoundsTimer) clearTimeout(saveBoundsTimer);
  saveBoundsTimer = setTimeout(() => {
    writeWindowBounds();
  }, 150);
}

function readPersistedState() {
  if (lastKnownState && typeof lastKnownState === 'object') {
    return lastKnownState;
  }
  try {
    const backupPath = getBackupFilePath();
    if (fs.existsSync(backupPath)) {
      const raw = fs.readFileSync(backupPath, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        lastKnownState = parsed;
        return parsed;
      }
    }
  } catch (_) {}
  return null;
}

function writePersistedState(jsonStringOrObj) {
  try {
    const serialized = typeof jsonStringOrObj === 'string'
      ? jsonStringOrObj
      : JSON.stringify(jsonStringOrObj);
    if (!serialized) return;
    const parsed = JSON.parse(serialized);
    if (parsed && typeof parsed === 'object') {
      lastKnownState = parsed;
      fs.writeFileSync(getBackupFilePath(), serialized, 'utf8');
    }
  } catch (_) {}
}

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
  const savedBounds = readWindowBounds();

  mainWindow = new BrowserWindow({
    x: savedBounds ? savedBounds.x : undefined,
    y: savedBounds ? savedBounds.y : undefined,
    width: savedBounds ? savedBounds.width : 480,
    height: savedBounds ? savedBounds.height : 680,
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

  mainWindow.on('move', scheduleSaveWindowBounds);
  mainWindow.on('resize', scheduleSaveWindowBounds);

  mainWindow.on('minimize', (e) => {
    e.preventDefault();
    writeWindowBounds();
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.hide();
    }
  });

  mainWindow.on('close', (e) => {
    writeWindowBounds();
    if (!isQuitting) {
      e.preventDefault();
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('flush-before-close');
        setTimeout(() => {
          if (!isQuitting && mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.hide();
          }
        }, 120);
      }
    }
  });
}

function buildAlertHtml(payload) {
  const safe = (v) => String(v || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

  const accent = /^#[0-9a-fA-F]{6}$/.test(payload.accent || '') ? payload.accent : '#3b82f6';
  const priorityLabel = payload.priority === 'high' ? 'YÜKSEK ÖNCELİK' : payload.priority === 'low' ? 'DÜŞÜK ÖNCELİK' : 'ORTA ÖNCELİK';
  const priorityColor = payload.priority === 'high' ? '#f43f5e' : payload.priority === 'low' ? '#10b981' : '#f59e0b';
  const scheduleParts = [];
  if (payload.date) scheduleParts.push(`📅 ${safe(payload.date)}`);
  if (payload.time) scheduleParts.push(`⏰ ${safe(payload.time)}`);
  const scheduleLine = scheduleParts.length > 0 ? `<div class="meta-pill">${scheduleParts.join(' · ')}</div>` : '';
  const noteBlock = payload.note ? `<div class="note-box">${safe(payload.note)}</div>` : '';

  return `<!DOCTYPE html>
<html lang="tr">
<head>
  <meta charset="UTF-8" />
  <style>
    * { box-sizing: border-box; font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; }
    html, body {
      margin: 0; padding: 0; width: 100%; height: 100%;
      background: #101318; color: #f3f4f6;
      border: 2px solid ${accent}; border-radius: 20px;
      overflow: hidden; user-select: none;
      display: flex; flex-direction: column; justify-content: space-between;
      padding: 20px 22px;
    }
    .top-bar { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
    .brand { display: flex; align-items: center; gap: 10px; min-width: 0; }
    .bell {
      width: 38px; height: 38px; border-radius: 12px;
      background: ${accent}; color: #fff; font-size: 18px;
      display: flex; align-items: center; justify-content: center; flex-shrink: 0;
    }
    .cat { font-size: 11px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; color: #9ca3af; }
    .sub { font-size: 12px; color: #d1d5db; font-weight: 600; }
    .badge {
      font-size: 11px; font-weight: 700; padding: 4px 10px; border-radius: 999px;
      color: ${priorityColor}; border: 1px solid ${priorityColor}66; background: ${priorityColor}22;
      white-space: nowrap;
    }
    .content { margin: 12px 0; overflow-y: auto; flex: 1; }
    .title { font-size: 20px; font-weight: 700; line-height: 1.3; color: #ffffff; word-break: break-word; margin-bottom: 10px; }
    .meta-pill {
      display: inline-block; font-size: 12px; font-weight: 600;
      background: rgba(255,255,255,0.08); border: 1px solid rgba(255,255,255,0.14);
      padding: 5px 10px; border-radius: 10px; color: #e5e7eb; margin-bottom: 10px;
    }
    .note-box {
      font-size: 14px; line-height: 1.5; color: #e5e7eb;
      background: rgba(255,255,255,0.05); border: 1px solid rgba(255,255,255,0.1);
      border-radius: 14px; padding: 12px 14px; white-space: pre-wrap; word-break: break-word;
    }
    .actions { display: flex; justify-content: flex-end; gap: 10px; padding-top: 8px; }
    button {
      border: 0; border-radius: 12px; padding: 10px 16px;
      font-size: 13px; font-weight: 600; cursor: pointer;
    }
    .btn-secondary { background: rgba(255,255,255,0.12); color: #f3f4f6; }
    .btn-secondary:hover { background: rgba(255,255,255,0.2); }
    .btn-primary { background: ${accent}; color: #ffffff; }
    .btn-primary:hover { filter: brightness(1.08); }
  </style>
</head>
<body>
  <div>
    <div class="top-bar">
      <div class="brand">
        <div class="bell">🔔</div>
        <div>
          <div class="cat">${safe(payload.category || 'Hatırlatıcı')}</div>
          <div class="sub">Ekran Üstü Hatırlatıcı Uyarısı</div>
        </div>
      </div>
      <div class="badge">${priorityLabel}</div>
    </div>
    <div class="content">
      <div class="title">${safe(payload.title)}</div>
      ${scheduleLine}
      ${noteBlock}
    </div>
  </div>
  <div class="actions">
    <button class="btn-secondary" id="snoozeBtn">+10 dk Ertele</button>
    <button class="btn-secondary" id="dismissBtn">Kapat</button>
    <button class="btn-primary" id="completeBtn">Tamamlandı</button>
  </div>
  <script>
    const { ipcRenderer } = require('electron');
    const itemId = ${JSON.stringify(payload.id || '')};
    const sendAction = (action) => {
      ipcRenderer.send('alert-window-action', { id: itemId, action });
    };
    document.getElementById('snoozeBtn').addEventListener('click', () => sendAction('snooze'));
    document.getElementById('dismissBtn').addEventListener('click', () => sendAction('dismiss'));
    document.getElementById('completeBtn').addEventListener('click', () => sendAction('complete'));
  </script>
</body>
</html>`;
}

function openOverlayAlertWindow(payload) {
  const iconPath = path.join(__dirname, 'icon.ico');
  const primaryDisplay = screen.getPrimaryDisplay();
  const { width: sw, height: sh } = primaryDisplay.workAreaSize;
  const winW = 480;
  const winH = 310;
  const x = Math.max(20, Math.round((sw - winW) / 2));
  const y = Math.max(20, Math.round((sh - winH) / 2));

  if (alertWindow && !alertWindow.isDestroyed()) {
    alertWindow.destroy();
    alertWindow = null;
  }

  alertWindow = new BrowserWindow({
    width: winW,
    height: winH,
    x,
    y,
    frame: false,
    transparent: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: false,
    alwaysOnTop: true,
    focusable: true,
    backgroundColor: '#101318',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      contextIsolation: false,
      nodeIntegration: true
    }
  });

  alertWindow.setAlwaysOnTop(true, 'screen-saver');
  if (typeof alertWindow.setVisibleOnAllWorkspaces === 'function') {
    alertWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  }

  alertWindow.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(buildAlertHtml(payload || {})));

  alertWindow.once('ready-to-show', () => {
    if (!alertWindow || alertWindow.isDestroyed()) return;
    alertWindow.setAlwaysOnTop(true, 'screen-saver');
    alertWindow.show();
    alertWindow.focus();
    alertWindow.moveTop();
  });

  if (process.platform === 'win32' && mainWindow && !mainWindow.isDestroyed() && typeof mainWindow.flashFrame === 'function') {
    mainWindow.flashFrame(true);
  }

  try {
    if (Notification.isSupported() && payload && payload.title) {
      const sysNotif = new Notification({
        title: `Hatırlatıcı: ${payload.title}`,
        body: payload.note || `${payload.category || 'Hatırlatıcı'} ${payload.time ? '· ' + payload.time : ''}`,
        icon: fs.existsSync(iconPath) ? iconPath : undefined,
        urgency: 'critical'
      });
      sysNotif.show();
    }
  } catch (_) {}
}

function applyBackgroundAlertAction(data) {
  if (!data || !data.id) return;
  const current = readPersistedState();
  if (!current || !Array.isArray(current.items)) return;
  const target = current.items.find((i) => i.id === data.id);
  if (!target) return;

  const now = new Date();
  const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

  if (data.action === 'complete') {
    target.done = true;
    writePersistedState(current);
  } else if (data.action === 'snooze') {
    const baseMins = target.time && /^\d{2}:\d{2}$/.test(target.time)
      ? Number(target.time.slice(0, 2)) * 60 + Number(target.time.slice(3, 5))
      : now.getHours() * 60 + now.getMinutes();
    const nextMins = (baseMins + 10) % (24 * 60);
    target.time = `${String(Math.floor(nextMins / 60)).padStart(2, '0')}:${String(nextMins % 60).padStart(2, '0')}`;
    triggeredDueKeys.delete(`${target.id}-${todayStr}-${target.time}`);
    writePersistedState(current);
  }

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('alert-action-from-overlay', data);
  }
}

function checkBackgroundReminders() {
  const current = readPersistedState();
  if (!current || !Array.isArray(current.items)) return;
  const settings = current.settings || {};
  if (settings.dueAlerts === false) return;

  const now = new Date();
  const yyyy = String(now.getFullYear());
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const currentYYYYMMDD = `${yyyy}-${mm}-${dd}`;
  const currentHHMM = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;

  current.items.forEach((item) => {
    if (!item || item.done || !item.time || item.time !== currentHHMM) return;
    if (item.date && item.date !== currentYYYYMMDD) return;
    const key = `${item.id}-${currentYYYYMMDD}-${item.time}`;
    if (triggeredDueKeys.has(key)) return;
    triggeredDueKeys.add(key);
    openOverlayAlertWindow({
      id: item.id,
      title: item.title,
      category: item.category,
      priority: item.priority,
      date: item.date || '',
      time: item.time || '',
      note: item.note || '',
      themeMode: settings.themeMode,
      accent: settings.accent
    });
  });
}

ipcMain.on('sync-state-snapshot', (_event, jsonString) => {
  if (typeof jsonString === 'string') {
    writePersistedState(jsonString);
  }
});

ipcMain.on('open-overlay-alert', (_event, payload) => {
  openOverlayAlertWindow(payload || {});
});

ipcMain.on('alert-window-action', (_event, data) => {
  applyBackgroundAlertAction(data || {});
  if (alertWindow && !alertWindow.isDestroyed()) {
    alertWindow.close();
    alertWindow = null;
  }
});

ipcMain.on('window-control', (_event, action) => {
  if (!mainWindow) return;
  if (action === 'minimize') {
    writeWindowBounds();
    mainWindow.hide();
  } else if (action === 'toggle-maximize') {
    mainWindow.isMaximized() ? mainWindow.unmaximize() : mainWindow.maximize();
    scheduleSaveWindowBounds();
  } else if (action === 'close') {
    writeWindowBounds();
    mainWindow.hide();
  }
});

ipcMain.on('save-and-close-now', (_event, payload) => {
  writeWindowBounds();
  writePersistedState(payload);
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.hide();
  }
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
      label: 'Tamamen Çıkış',
      click: () => {
        writeWindowBounds();
        isQuitting = true;
        if (alertWindow && !alertWindow.isDestroyed()) {
          alertWindow.destroy();
        }
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.destroy();
        }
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
  readPersistedState();
  if (!app.getLoginItemSettings().wasOpenedAtLogin && isFirstRunForAutoStart()) {
    setAutoStartEnabled(true);
  }
  createWindow();
  createTray();
  checkBackgroundReminders();
  setInterval(checkBackgroundReminders, 10000);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', () => {
  writeWindowBounds();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && isQuitting) app.quit();
});
