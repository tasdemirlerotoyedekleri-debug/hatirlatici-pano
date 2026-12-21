const fs = require('fs');
const path = require('path');

/**
 * 256x256 boyutunda geçerli bir PNG verisi üretir (IHDR genişlik=256, yükseklik=256, RGBA).
 * Harici bağımlılık gerektirmeden CRC32 hesaplayarak standart PNG bayt dizisi oluşturur.
 */
function create256x256PngBuffer() {
  const width = 256;
  const height = 256;

  // CRC32 tablosu (IEEE 802.3)
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    crcTable[n] = c >>> 0;
  }

  function crc32(buf) {
    let crc = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
      crc = crcTable[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function makeChunk(typeStr, dataBuf) {
    const typeBuf = Buffer.from(typeStr, 'ascii');
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(dataBuf.length, 0);
    const crcInput = Buffer.concat([typeBuf, dataBuf]);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(crcInput), 0);
    return Buffer.concat([lenBuf, typeBuf, dataBuf, crcBuf]);
  }

  // Ham piksel verisi: her satırın başında filtre baytı (0) + 256 * 4 bayt RGBA
  const rawRowBytes = 1 + width * 4;
  const rawImage = Buffer.alloc(rawRowBytes * height);

  for (let y = 0; y < height; y++) {
    const rowStart = y * rawRowBytes;
    rawImage[rowStart] = 0; // Filter type 0 (None)

    for (let x = 0; x < width; x++) {
      const px = rowStart + 1 + x * 4;

      // Arka plan: koyu pano lacivert-gri (#121417)
      let r = 18;
      let g = 20;
      let b = 23;
      let a = 255;

      // Dış çerçeve vurgusu (mavi #3b82f6)
      const isBorder = (x >= 18 && x <= 238 && (y < 28 || y > 228)) ||
                       (y >= 18 && y <= 238 && (x < 28 || x > 228));
      if (isBorder) {
        r = 59;
        g = 130;
        b = 246;
      }

      // Üst pano başlık/iğne şeridi (#3b82f6)
      if (x >= 88 && x <= 168 && y >= 46 && y <= 70) {
        r = 59;
        g = 130;
        b = 246;
      }

      // Üç öncelik satırı (kırmızı, kehribar, zümrüt noktalar + açık çubuklar)
      const rows = [
        { y0: 100, y1: 118, dotColor: [244, 63, 94], barEnd: 186, barColor: [243, 244, 246] },
        { y0: 136, y1: 154, dotColor: [245, 158, 11], barEnd: 172, barColor: [203, 213, 225] },
        { y0: 172, y1: 190, dotColor: [16, 185, 129], barEnd: 158, barColor: [148, 163, 184] }
      ];

      for (const row of rows) {
        if (y >= row.y0 && y <= row.y1) {
          const dx = x - 79;
          const dy = y - (row.y0 + 9);
          if (dx * dx + dy * dy <= 81) {
            r = row.dotColor[0];
            g = row.dotColor[1];
            b = row.dotColor[2];
          } else if (x >= 100 && x <= row.barEnd && y >= row.y0 + 2 && y <= row.y1 - 2) {
            r = row.barColor[0];
            g = row.barColor[1];
            b = row.barColor[2];
          }
        }
      }

      rawImage[px] = r;
      rawImage[px + 1] = g;
      rawImage[px + 2] = b;
      rawImage[px + 3] = a;
    }
  }

  const zlib = require('zlib');
  const compressedData = zlib.deflateSync(rawImage, { level: 6 });

  // PNG imzası (8 bayt)
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  // IHDR (13 bayt): width=256, height=256, bitDepth=8, colorType=6 (RGBA)
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(width, 0);
  ihdrData.writeUInt32BE(height, 4);
  ihdrData[8] = 8;
  ihdrData[9] = 6;
  ihdrData[10] = 0;
  ihdrData[11] = 0;
  ihdrData[12] = 0;

  const ihdrChunk = makeChunk('IHDR', ihdrData);
  const idatChunk = makeChunk('IDAT', compressedData);
  const iendChunk = makeChunk('IEND', Buffer.alloc(0));

  return Buffer.concat([signature, ihdrChunk, idatChunk, iendChunk]);
}

/**
 * Geçerli bir 256x256 PNG gömülü ICO dosyası (icon.ico) ve installer.nsh üretir.
 */
function generateAssets() {
  try {
    const pngBytes = create256x256PngBuffer();

    // ICO dosya başlığı (6 bayt): Reserved=0, Type=1 (ICO), Count=1
    const icoHeader = Buffer.alloc(6);
    icoHeader.writeUInt16LE(0, 0);
    icoHeader.writeUInt16LE(1, 2);
    icoHeader.writeUInt16LE(1, 4);

    // ICO dizin girdisi (16 bayt): ICO formatında 256px genişlik/yükseklik 0 ile temsil edilir
    const dirEntry = Buffer.alloc(16);
    dirEntry[0] = 0; // Genişlik (0 = 256px)
    dirEntry[1] = 0; // Yükseklik (0 = 256px)
    dirEntry[2] = 0; // Renk paleti (0 = yok)
    dirEntry[3] = 0; // Ayrılmış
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

    console.log(`256x256 icon.ico (${icoBuffer.length} bayt) ve installer.nsh başarıyla oluşturuldu.`);
  } catch (err) {
    console.error('Varlık oluşturma hatası:', err);
    process.exit(1);
  }
}

generateAssets();
