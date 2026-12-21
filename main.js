const { app, BrowserWindow, Tray, Menu, nativeImage, ipcMain, Notification, screen } = require('electron');
const path = require('path');
const fs = require('fs');

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
}

let mainWindow = null;
let alertWindow = null;
let tray = null;
let isQuitting = false;
let lastKnownState = null;
let saveBoundsTimer = null;
let saveStateTimer = null;
let backgroundCheckTimer = null;
let minuteAlignTimeout = null;
let lastCheckedMinuteKey = '';
const triggeredDueKeys = new Set();

function getBackupFilePath() {
  return path.join(app.getPath('userData'), 'pano-backup.json');
}

function getBoundsFilePath() {
  return path.join(app.getPath('userData'), 'window-bounds.json');
}

function resolveTrayIcon() {
  const candidates = [
    path.join(__dirname, 'icon.ico'),
    path.join(process.resourcesPath || __dirname, 'icon.ico'),
    path.join(app.getAppPath(), 'icon.ico')
  ];

  for (const candidate of candidates) {
    try {
      if (candidate && fs.existsSync(candidate)) {
        const img = nativeImage.createFromPath(candidate);
        if (img && !img.isEmpty()) {
          return img.resize({ width: 16, height: 16 });
        }
      }
    } catch (_) {}
  }

  const fallbackPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAWUlEQVR42mNgGAWjYBSMglEwCkbBsAFsH4MPR/7///8/AwMDAwMDIyMjAyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIxoAAAYWGC3s0T3/AAAAAElFTkSuQmCC',
    'base64'
  );
  const fallbackImg = nativeImage.createFromBuffer(fallbackPng);
  return fallbackImg && !fallbackImg.isEmpty() ? fallbackImg.resize({ width: 16, height: 16 }) : nativeImage.createEmpty();
}

function isValidBounds(bounds) {
  if (!bounds || typeof bounds !== 'object') return false;
  const { x, y, width, height } = bounds;
  if (typeof width !== 'number' || typeof height !== 'number') return false;
  if (width < 320 || height < 320) return false;
  if (typeof x !== 'number' || typeof y !== 'number') return false;
  if (Number.isNaN(x) || Number.isNaN(y) || Number.isNaN(width) || Number.isNaN(height)) return false;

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
  }, 1500);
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

function syncAutoStartWithState(stateObj) {
  try {
    if (stateObj && stateObj.settings && typeof stateObj.settings.autoStart === 'boolean') {
      if (getAutoStartEnabled() !== stateObj.settings.autoStart) {
        setAutoStartEnabled(stateObj.settings.autoStart);
      }
    }
  } catch (_) {}
}

function readPersistedState(forceDiskReload = false) {
  if (!forceDiskReload && lastKnownState && typeof lastKnownState === 'object') {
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
      syncAutoStartWithState(parsed);
      fs.writeFileSync(getBackupFilePath(), serialized, 'utf8');
    }
  } catch (_) {}
}

function scheduleSavePersistedState(jsonStringOrObj) {
  if (typeof jsonStringOrObj === 'string') {
    try {
      const parsed = JSON.parse(jsonStringOrObj);
      if (parsed && typeof parsed === 'object') {
        lastKnownState = parsed;
        syncAutoStartWithState(parsed);
      }
    } catch (_) {}
  }
  if (saveStateTimer) clearTimeout(saveStateTimer);
  saveStateTimer = setTimeout(() => {
    writePersistedState(lastKnownState || jsonStringOrObj);
  }, 1500);
}

function pushLatestStateToRenderer() {
  try {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const latest = readPersistedState(false);
    if (latest && mainWindow.webContents && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send('sync-state-from-main', JSON.stringify(latest));
    }
  } catch (_) {}
}

function applyMicroPowerMode(isLowPower) {
  try {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const wc = mainWindow.webContents;
    if (!wc || wc.isDestroyed()) return;
    if (typeof wc.setFrameRate === 'function') {
      wc.setFrameRate(isLowPower ? 1 : 30);
    }
    if (typeof wc.setBackgroundThrottling === 'function') {
      wc.setBackgroundThrottling(true);
    }
  } catch (_) {}
}

function showMainWindow() {
  try {
    createTray();
    if (!mainWindow || mainWindow.isDestroyed()) {
      createWindow();
      return;
    }
    applyMicroPowerMode(false);
    pushLatestStateToRenderer();
    if (mainWindow.isMinimized()) {
      mainWindow.restore();
    }
    mainWindow.setSkipTaskbar(false);
    mainWindow.show();
    mainWindow.focus();
  } catch (_) {}
}

function minimizeMainWindowNormally() {
  try {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (saveBoundsTimer) {
      clearTimeout(saveBoundsTimer);
      saveBoundsTimer = null;
    }
    writeWindowBounds();
    if (saveStateTimer) {
      clearTimeout(saveStateTimer);
      saveStateTimer = null;
    }
    if (lastKnownState) {
      writePersistedState(lastKnownState);
    }
    mainWindow.setSkipTaskbar(false);
    applyMicroPowerMode(true);
    if (!mainWindow.isMinimized()) {
      mainWindow.minimize();
    }
  } catch (_) {}
}

function hideMainWindowToBackground() {
  try {
    createTray();
    if (saveBoundsTimer) {
      clearTimeout(saveBoundsTimer);
      saveBoundsTimer = null;
    }
    writeWindowBounds();
    if (saveStateTimer) {
      clearTimeout(saveStateTimer);
      saveStateTimer = null;
    }
    if (lastKnownState) {
      writePersistedState(lastKnownState);
    }
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) {
      mainWindow.restore();
    }
    mainWindow.setSkipTaskbar(true);
    mainWindow.hide();
    applyMicroPowerMode(true);
  } catch (_) {}
}

function cleanupAllAppDataOnUninstall() {
  try {
    app.setLoginItemSettings({ openAtLogin: false, path: process.execPath });
  } catch (_) {}

  try {
    const targets = [
      getBackupFilePath(),
      getBoundsFilePath(),
      path.join(app.getPath('userData'), 'autostart-initialized.flag')
    ];
    targets.forEach((filePath) => {
      if (filePath && fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    });
  } catch (_) {}

  try {
    const userDataDir = app.getPath('userData');
    if (userDataDir && fs.existsSync(userDataDir)) {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    }
  } catch (_) {}
}

function createWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    showMainWindow();
    return;
  }

  const iconPath = path.join(__dirname, 'icon.ico');
  const savedBounds = readWindowBounds();

  // Ana pencerenin dış köşelerinin şeffaf kalması ve kendi yuvarlatılmış pano kartını göstermesi için ayarlar
  mainWindow = new BrowserWindow({
    x: savedBounds ? savedBounds.x : undefined,
    y: savedBounds ? savedBounds.y : undefined,
    width: savedBounds ? savedBounds.width : 480,
    height: savedBounds ? savedBounds.height : 680,
    minWidth: 320,
    minHeight: 320,
    resizable: true,
    frame: false,
    transparent: true,
    hasShadow: false,
    show: false,
    skipTaskbar: false,
    backgroundColor: '#00000000',
    autoHideMenuBar: true,
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: true,
      preload: path.join(__dirname, 'preload.js')
    }
  });

  mainWindow.loadFile(path.join(__dirname, 'index.html'));

  mainWindow.once('ready-to-show', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    pushLatestStateToRenderer();
    mainWindow.setSkipTaskbar(false);
    mainWindow.show();
    mainWindow.focus();
  });

  mainWindow.on('move', scheduleSaveWindowBounds);
  mainWindow.on('resize', scheduleSaveWindowBounds);

  mainWindow.on('minimize', () => {
    applyMicroPowerMode(true);
  });

  mainWindow.on('restore', () => {
    applyMicroPowerMode(false);
    pushLatestStateToRenderer();
  });

  mainWindow.on('hide', () => {
    applyMicroPowerMode(true);
  });

  mainWindow.on('show', () => {
    applyMicroPowerMode(false);
    pushLatestStateToRenderer();
  });

  mainWindow.on('close', (e) => {
    writeWindowBounds();
    if (!isQuitting) {
      e.preventDefault();
      hideMainWindowToBackground();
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
      background: transparent; color: #f3f4f6;
      overflow: hidden; user-select: none;
    }
    .alert-card {
      width: 100%; height: 100%;
      background: #101318;
      border: 2px solid ${accent}; border-radius: 20px;
      display: flex; flex-direction: column; justify-content: space-between;
      padding: 18px 20px;
      overflow: hidden;
    }
    .top-bar { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
    .brand { display: flex; align-items: center; gap: 10px; min-width: 0; }
    .bell {
      width: 36px; height: 36px; border-radius: 10px;
      background: ${accent}; color: #fff; font-size: 17px;
      display: flex; align-items: center; justify-content: center; flex-shrink: 0;
    }
    .cat { font-size: 11px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; color: #9ca3af; }
    .sub { font-size: 12px; color: #d1d5db; font-weight: 600; }
    .badge {
      font-size: 11px; font-weight: 700; padding: 4px 10px; border-radius: 999px;
      color: ${priorityColor}; border: 1px solid ${priorityColor}66; background: ${priorityColor}22;
      white-space: nowrap;
    }
    .content { margin: 10px 0; overflow-y: auto; flex: 1; }
    .title { font-size: 19px; font-weight: 700; line-height: 1.3; color: #ffffff; word-break: break-word; margin-bottom: 8px; }
    .meta-pill {
      display: inline-block; font-size: 12px; font-weight: 600;
      background: rgba(255,255,255,0.08); border: 1px solid rgba(255,255,255,0.14);
      padding: 4px 10px; border-radius: 8px; color: #e5e7eb; margin-bottom: 8px;
    }
    .note-box {
      font-size: 13px; line-height: 1.5; color: #e5e7eb;
      background: rgba(255,255,255,0.05); border: 1px solid rgba(255,255,255,0.1);
      border-radius: 12px; padding: 10px 12px; white-space: pre-wrap; word-break: break-word;
    }
    .actions { display: flex; justify-content: flex-end; gap: 8px; padding-top: 6px; }
    button {
      border: 0; border-radius: 10px; padding: 9px 14px;
      font-size: 12px; font-weight: 600; cursor: pointer;
    }
    .btn-secondary { background: rgba(255,255,255,0.12); color: #f3f4f6; }
    .btn-secondary:hover { background: rgba(255,255,255,0.2); }
    .btn-primary { background: ${accent}; color: #ffffff; }
    .btn-primary:hover { filter: brightness(1.08); }
  </style>
</head>
<body>
  <div class="alert-card">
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

  // Uyarı penceresinin köşelerinde dış kutu oluşmaması için şeffaf ve gölgesiz açılır
  alertWindow = new BrowserWindow({
    width: winW,
    height: winH,
    x,
    y,
    frame: false,
    transparent: true,
    hasShadow: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: false,
    backgroundColor: '#00000000',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      contextIsolation: false,
      nodeIntegration: true,
      backgroundThrottling: true
    }
  });

  if (alertWindow.webContents && typeof alertWindow.webContents.setFrameRate === 'function') {
    alertWindow.webContents.setFrameRate(15);
  }
  alertWindow.setAlwaysOnTop(true, 'screen-saver');
  if (typeof alertWindow.setVisibleOnAllWorkspaces === 'function') {
    alertWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  }

  alertWindow.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(buildAlertHtml(payload || {})));

  alertWindow.once('ready-to-show', () => {
    if (!alertWindow || alertWindow.isDestroyed()) return;
    alertWindow.setAlwaysOnTop(true, 'screen-saver');
    alertWindow.showInactive();
  });

  alertWindow.on('closed', () => {
    alertWindow = null;
  });

  try {
    if (Notification.isSupported() && payload && payload.title) {
      const sysNotif = new Notification({
        title: `Hatırlatıcı: ${payload.title}`,
        body: payload.note || `${payload.category || 'Hatırlatıcı'} ${payload.time ? '· ' + payload.time : ''}`,
        icon: fs.existsSync(iconPath) ? iconPath : undefined,
        silent: true
      });
      sysNotif.show();
    }
  } catch (_) {}
}

function applyBackgroundAlertAction(data) {
  if (!data || !data.id) return;
  const current = readPersistedState(false);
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

  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) {
    mainWindow.webContents.send('alert-action-from-overlay', data);
    mainWindow.webContents.send('sync-state-from-main', JSON.stringify(current));
  }
}

function checkBackgroundReminders() {
  const now = new Date();
  const yyyy = String(now.getFullYear());
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const currentYYYYMMDD = `${yyyy}-${mm}-${dd}`;
  const currentHHMM = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const minuteKey = `${currentYYYYMMDD}-${currentHHMM}`;

  if (minuteKey === lastCheckedMinuteKey) return;
  lastCheckedMinuteKey = minuteKey;

  const current = readPersistedState(false);
  if (!current || !Array.isArray(current.items) || current.items.length === 0) return;
  const settings = current.settings || {};
  if (settings.dueAlerts === false) return;

  current.items.forEach((item) => {
    if (!item || item.done || !item.time || item.time !== currentHHMM) return;
    if (item.date && item.date !== currentYYYYMMDD) return;
    const key = `${item.id}-${minuteKey}`;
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

function startAlignedMinuteScheduler() {
  if (minuteAlignTimeout) {
    clearTimeout(minuteAlignTimeout);
    minuteAlignTimeout = null;
  }
  if (backgroundCheckTimer) {
    clearInterval(backgroundCheckTimer);
    backgroundCheckTimer = null;
  }
  checkBackgroundReminders();
  const now = new Date();
  const msToNextMinute = (60 - now.getSeconds()) * 1000 - now.getMilliseconds();
  minuteAlignTimeout = setTimeout(() => {
    checkBackgroundReminders();
    backgroundCheckTimer = setInterval(checkBackgroundReminders, 60000);
  }, Math.max(250, msToNextMinute));
}

ipcMain.on('sync-state-snapshot', (_event, jsonString) => {
  if (typeof jsonString === 'string') {
    scheduleSavePersistedState(jsonString);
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
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (action === 'minimize') {
    minimizeMainWindowNormally();
  } else if (action === 'toggle-maximize') {
    mainWindow.isMaximized() ? mainWindow.unmaximize() : mainWindow.maximize();
    scheduleSaveWindowBounds();
  } else if (action === 'close') {
    hideMainWindowToBackground();
  }
});

ipcMain.on('save-and-close-now', (_event, payload) => {
  if (saveBoundsTimer) {
    clearTimeout(saveBoundsTimer);
    saveBoundsTimer = null;
  }
  if (saveStateTimer) {
    clearTimeout(saveStateTimer);
    saveStateTimer = null;
  }
  writeWindowBounds();
  writePersistedState(payload);
  hideMainWindowToBackground();
});

ipcMain.handle('get-auto-start', () => getAutoStartEnabled());
ipcMain.on('set-auto-start', (_event, enabled) => {
  const val = Boolean(enabled);
  setAutoStartEnabled(val);
  if (lastKnownState && typeof lastKnownState === 'object') {
    lastKnownState.settings = { ...(lastKnownState.settings || {}), autoStart: val };
    scheduleSavePersistedState(lastKnownState);
  }
});

function exitAppCompletely() {
  if (saveBoundsTimer) {
    clearTimeout(saveBoundsTimer);
    saveBoundsTimer = null;
  }
  if (saveStateTimer) {
    clearTimeout(saveStateTimer);
    saveStateTimer = null;
  }
  if (minuteAlignTimeout) {
    clearTimeout(minuteAlignTimeout);
    minuteAlignTimeout = null;
  }
  if (backgroundCheckTimer) {
    clearInterval(backgroundCheckTimer);
    backgroundCheckTimer = null;
  }
  writeWindowBounds();
  if (lastKnownState) {
    writePersistedState(lastKnownState);
  }
  isQuitting = true;

  if (tray) {
    try {
      tray.destroy();
    } catch (_) {}
    tray = null;
  }
  if (alertWindow && !alertWindow.isDestroyed()) {
    alertWindow.destroy();
    alertWindow = null;
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.destroy();
    mainWindow = null;
  }
  app.quit();
}

function createTray() {
  if (tray && !tray.isDestroyed()) {
    try {
      tray.setToolTip('Hatırlatıcı Pano');
    } catch (_) {}
    return;
  }

  const icon = resolveTrayIcon();
  tray = new Tray(icon);
  tray.setToolTip('Hatırlatıcı Pano');
  tray.setIgnoreDoubleClickEvents(false);
  // Windows'ta sağ/sol tık olaylarının engellenmemesi için sabit contextMenu yerine manuel popUpContextMenu kullanılır
  tray.setContextMenu(null);

  const contextMenu = Menu.fromTemplate([
    {
      label: 'Panoyu Göster',
      click: () => {
        showMainWindow();
      }
    },
    {
      label: 'Tepsiye Gizle',
      click: () => {
        hideMainWindowToBackground();
      }
    },
    { type: 'separator' },
    {
      label: 'Kapat (Tamamen Çıkış)',
      click: () => {
        exitAppCompletely();
      }
    }
  ]);

  tray.on('click', () => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      createWindow();
      return;
    }
    if (mainWindow.isVisible() && !mainWindow.isMinimized()) {
      hideMainWindowToBackground();
    } else {
      showMainWindow();
    }
  });

  tray.on('right-click', () => {
    if (tray && !tray.isDestroyed()) {
      tray.popUpContextMenu(contextMenu);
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

app.on('second-instance', () => {
  showMainWindow();
});

app.whenReady().then(() => {
  if (process.argv.includes('--cleanup-uninstall')) {
    cleanupAllAppDataOnUninstall();
    app.exit(0);
    return;
  }

  const loaded = readPersistedState(true);
  if (!app.getLoginItemSettings().wasOpenedAtLogin && isFirstRunForAutoStart()) {
    const initialAuto = loaded && loaded.settings && typeof loaded.settings.autoStart === 'boolean'
      ? loaded.settings.autoStart
      : true;
    setAutoStartEnabled(initialAuto);
  } else if (loaded) {
    syncAutoStartWithState(loaded);
  }

  createTray();
  createWindow();
  startAlignedMinuteScheduler();

  app.on('activate', () => {
    showMainWindow();
  });
});

app.on('before-quit', () => {
  if (saveBoundsTimer) {
    clearTimeout(saveBoundsTimer);
    saveBoundsTimer = null;
  }
  if (saveStateTimer) {
    clearTimeout(saveStateTimer);
    saveStateTimer = null;
  }
  writeWindowBounds();
  if (lastKnownState) {
    writePersistedState(lastKnownState);
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && isQuitting) app.quit();
});
