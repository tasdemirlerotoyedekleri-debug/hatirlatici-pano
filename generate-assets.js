const fs = require('fs');
const path = require('path');

/**
 * Geçerli bir 16x16 PNG + ICO başlığı üreterek icon.ico ve installer.nsh dosyalarını oluşturur.
 */
function generateAssets() {
  try {
    // 16x16 düz mavi/koyu pano simgesi (geçerli PNG bayt dizisi)
    const pngBase64 =
      'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAWUlEQVR42mNgGAWjYBSMglEwCkbBsAFsH4MPR/7///8/AwMDAwMDIyMjAyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIxoAAAYWGC3s0T3/AAAAAElFTkSuQmCC';
    const pngBytes = Buffer.from(pngBase64, 'base64');

    // ICO dosya başlığı (6 bayt): Reserved=0, Type=1 (ICO), Count=1
    const icoHeader = Buffer.alloc(6);
    icoHeader.writeUInt16LE(0, 0);
    icoHeader.writeUInt16LE(1, 2);
    icoHeader.writeUInt16LE(1, 4);

    // ICO dizin girdisi (16 bayt)
    const dirEntry = Buffer.alloc(16);
    dirEntry[0] = 16; // Genişlik (16px)
    dirEntry[1] = 16; // Yükseklik (16px)
    dirEntry[2] = 0;  // Renk paleti (0 = yok)
    dirEntry[3] = 0;  // Ayrılmış
    dirEntry.writeUInt16LE(1, 4);  // Renk düzlemleri
    dirEntry.writeUInt16LE(32, 6); // Bit derinliği
    dirEntry.writeUInt32LE(pngBytes.length, 8); // Görsel boyutu
    dirEntry.writeUInt32LE(22, 12); // Veri ofseti (6 + 16 = 22)

    const icoBuffer = Buffer.concat([icoHeader, dirEntry, pngBytes]);
    fs.writeFileSync(path.join(process.cwd(), 'icon.ico'), icoBuffer);

    // NSIS özel kaldırma betiği (güvenli kaçışsız satır dizisi)
    const nshLines = [
      '!macro customUnInstall',
      '  ExecWait \'"$INSTDIR\\Hatirlatici Pano.exe" --cleanup-uninstall\'',
      '  RMDir /r "$APPDATA\\hatirlatici-pano"',
      '  RMDir /r "$APPDATA\\Hatirlatici Pano"',
      '  RMDir /r "$LOCALAPPDATA\\hatirlatici-pano-updater"',
      '  DeleteRegValue HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Run" "Hatirlatici Pano"',
      '!macroend',
      ''
    ];
    fs.writeFileSync(path.join(process.cwd(), 'installer.nsh'), nshLines.join('\r\n'), 'utf8');

    console.log('icon.ico ve installer.nsh başarıyla oluşturuldu.');
  } catch (err) {
    console.error('Varlık oluşturma hatası:', err);
    process.exit(1);
  }
}

generateAssets();
