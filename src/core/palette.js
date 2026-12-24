// Farbpaletten lesen: GIMP .gpl, JASC .pal, .hex, Paint.NET .txt oder ein Bild
import { rgbToHex } from './materials.js';
import { bytesToImage, bytesToText } from './platform.js';

export const PALETTE_EXTS = ['gpl', 'pal', 'hex', 'txt', 'png', 'gif', 'bmp', 'webp'];

/** Liefert [{ color: '#rrggbb', name? }] ohne Doppelte */
export async function readPalette(name, bytes) {
  const ext = name.toLowerCase().split('.').pop(), out = new Map(), add = (color, n) => { color = color.toLowerCase(); if (!out.has(color)) out.set(color, { color, name: n }); };
  if (['png', 'gif', 'bmp', 'webp'].includes(ext)) {
    const img = await bytesToImage(bytes, 'image/*');
    if (img.width * img.height > 4096 * 4096) throw new Error('Bild ist zu groß');
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
    const x = c.getContext('2d'); x.drawImage(img, 0, 0);
    const d = x.getImageData(0, 0, c.width, c.height).data;
    for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 127) { add(rgbToHex(d[i], d[i + 1], d[i + 2])); if (out.size > 255) throw new Error('Das Bild hat mehr als 255 Farben. Für Paletten eignen sich kleine Farbstreifen.'); }
    return [...out.values()];
  }
  for (const raw of bytesToText(bytes).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || /^[;/]/.test(line)) continue;
    const rgb = line.match(/^(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})(?:\s+(.*))?$/), hex = line.match(/^#?(?:[0-9a-f]{2})?([0-9a-f]{6})$/i);
    if (rgb && rgb.slice(1, 4).every((v) => +v < 256)) add(rgbToHex(+rgb[1], +rgb[2], +rgb[3]), rgb[4] && !/^(untitled|#?[0-9a-f]{6})$/i.test(rgb[4]) ? rgb[4].slice(0, 40) : undefined);
    else if (hex) add('#' + hex[1]);
  }
  if (!out.size) throw new Error('Keine Farben gefunden');
  return [...out.values()];
}
