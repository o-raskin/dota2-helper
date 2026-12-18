'use strict';

// Dota's own top-strip portraits for arcana and persona styles, read from the
// game's files on this PC (game/dota/pak01_dir.vpk). A hero with such a style
// equipped appears in the draft with that portrait instead of the standard one,
// so recognition uses them as extra templates for the same hero. Read-only:
// nothing is downloaded, and nothing in the game folder changes.

const fs = require('node:fs');
const path = require('node:path');

const FOLDER = 'panorama/images/heroes';
// Hero portraits are npc_dota_hero_<hero>_png; a style adds a suffix to the hero's name:
// nevermore_alt1 (an arcana style), invoker_persona1, wisp_alt, tidehunter_carnival (an event look).
const PORTRAIT = /^npc_dota_hero_([a-z0-9_]+)_png$/;
const MAX_TREE = 128 * 1024 * 1024, MAX_ENTRY = 4 * 1024 * 1024, MAX_SIDE = 1024;
const FORMATS = { DXT1: 1, DXT5: 2, RGBA8888: 4, PNG_RGBA8888: 16, PNG_DXT5: 18, BGRA8888: 28 };

async function readAt(file, length, position) {
  const handle = await fs.promises.open(file, 'r');
  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, position);
    return buffer.subarray(0, bytesRead);
  } finally { await handle.close(); }
}

/** Entries of one folder in a VPK (version 1 or 2) directory file. */
async function vpkEntries(directoryFile, folder, extension, accept) {
  const head = await readAt(directoryFile, 28, 0);
  if (head.length < 12 || head.readUInt32LE(0) !== 0x55aa1234) throw new Error('Not a VPK directory file.');
  const version = head.readUInt32LE(4), treeSize = head.readUInt32LE(8);
  const headerSize = version === 2 ? 28 : version === 1 ? 12 : 0;
  if (!headerSize || treeSize > MAX_TREE) throw new Error('Unsupported VPK directory file.');
  const tree = await readAt(directoryFile, treeSize, headerSize);
  if (tree.length < treeSize) throw new Error('Truncated VPK directory file.');
  let position = 0;
  const text = () => {
    const end = tree.indexOf(0, position);
    if (end < 0) throw new Error('Truncated VPK directory tree.');
    const value = tree.toString('utf8', position, end);
    position = end + 1;
    return value;
  };
  const entries = [];
  for (;;) {
    const type = text(); if (!type) break;
    for (;;) {
      const directory = text(); if (!directory) break;
      for (;;) {
        const name = text(); if (!name) break;
        if (position + 18 > tree.length) throw new Error('Truncated VPK directory tree.');
        const preloadBytes = tree.readUInt16LE(position + 4);
        if (type === extension && directory === folder && accept(name)) {
          entries.push({ name, archive: tree.readUInt16LE(position + 6), offset: tree.readUInt32LE(position + 8),
            length: tree.readUInt32LE(position + 12), preload: Buffer.from(tree.subarray(position + 18, position + 18 + preloadBytes)) });
        }
        position += 18 + preloadBytes;
      }
    }
  }
  return { entries, dataStart: headerSize + treeSize };
}

async function entryData(directoryFile, dataStart, entry) {
  if (entry.length > MAX_ENTRY) throw new Error('Portrait file is too large.');
  if (!entry.length) return entry.preload;
  const inDirectory = entry.archive === 0x7fff;
  const file = inDirectory ? directoryFile : directoryFile.replace(/_dir\.vpk$/i, `_${String(entry.archive).padStart(3, '0')}.vpk`);
  const data = await readAt(file, entry.length, inDirectory ? dataStart + entry.offset : entry.offset);
  if (data.length < entry.length) throw new Error('Truncated portrait file.');
  return Buffer.concat([entry.preload, data]);
}

function rgb565(value) {
  const r = (value >> 11) & 31, g = (value >> 5) & 63, b = value & 31;
  return [(r << 3) | (r >> 2), (g << 2) | (g >> 4), (b << 3) | (b >> 2)];
}

/** BC1 (DXT1) or BC3 (DXT5) blocks to BGRA. The largest mip level is stored last. */
function decodeBlocks(source, width, height, withAlpha) {
  const blockBytes = withAlpha ? 16 : 8, across = Math.ceil(width / 4), down = Math.ceil(height / 4);
  const size = across * down * blockBytes;
  if (source.length < size) return null;
  const base = source.length - size, out = Buffer.alloc(width * height * 4);
  const alpha = new Array(16).fill(255);
  for (let by = 0; by < down; by++) for (let bx = 0; bx < across; bx++) {
    const at = base + (by * across + bx) * blockBytes;
    if (withAlpha) {
      const a0 = source[at], a1 = source[at + 1], table = [a0, a1];
      if (a0 > a1) for (let i = 1; i < 7; i++) table.push(Math.round(((7 - i) * a0 + i * a1) / 7));
      else { for (let i = 1; i < 5; i++) table.push(Math.round(((5 - i) * a0 + i * a1) / 5)); table.push(0, 255); }
      for (let half = 0; half < 2; half++) {
        const bits = source[at + 2 + half * 3] | (source[at + 3 + half * 3] << 8) | (source[at + 4 + half * 3] << 16);
        for (let i = 0; i < 8; i++) alpha[half * 8 + i] = table[(bits >> (3 * i)) & 7];
      }
    }
    const c = at + (withAlpha ? 8 : 0);
    const v0 = source.readUInt16LE(c), v1 = source.readUInt16LE(c + 2), p0 = rgb565(v0), p1 = rgb565(v1);
    const fourColours = withAlpha || v0 > v1;
    const colours = [p0, p1, fourColours ? p0.map((x, k) => Math.round((2 * x + p1[k]) / 3)) : p0.map((x, k) => Math.round((x + p1[k]) / 2)),
      fourColours ? p0.map((x, k) => Math.round((x + 2 * p1[k]) / 3)) : [0, 0, 0]];
    const indices = source.readUInt32LE(c + 4);
    for (let i = 0; i < 16; i++) {
      const x = bx * 4 + (i % 4), y = by * 4 + Math.floor(i / 4);
      if (x >= width || y >= height) continue;
      const index = (indices >>> (2 * i)) & 3, [r, g, b] = colours[index], o = (y * width + x) * 4;
      out[o] = b; out[o + 1] = g; out[o + 2] = r;
      out[o + 3] = withAlpha ? alpha[i] : (!fourColours && index === 3 ? 0 : 255);
    }
  }
  return out;
}

/**
 * Valve stores many DXT5 portraits as YCoCg: Co, Cg and a scale in the colour
 * block and luma in the alpha block (van Waveren and Castaño, "Real-Time
 * YCoCg-DXT Compression"). Back to opaque BGRA in place.
 */
function fromYCoCg(data) {
  const clamp = value => Math.max(0, Math.min(255, Math.round(value)));
  for (let i = 0; i < data.length; i += 4) {
    const scale = (data[i] >> 3) + 1, co = (data[i + 2] - 128) / scale, cg = (data[i + 1] - 128) / scale, y = data[i + 3];
    data[i + 2] = clamp(y + co - cg); data[i + 1] = clamp(y + cg); data[i] = clamp(y - co - cg); data[i + 3] = 255;
  }
  return data;
}

/**
 * A compiled Source 2 texture (.vtex_c) to { width, height, data (BGRA) }.
 * Handles the formats Dota uses for hero portraits; null for anything else.
 */
function decodeTexture(file, decodePng) {
  if (!Buffer.isBuffer(file) || file.length < 16) return null;
  const blocks = 8 + file.readUInt32LE(8), count = file.readUInt32LE(12);
  let start = -1, size = 0;
  for (let i = 0; i < count && blocks + i * 12 + 12 <= file.length; i++) {
    const at = blocks + i * 12;
    if (file.toString('ascii', at, at + 4) !== 'DATA') continue;
    start = at + 4 + file.readUInt32LE(at + 4);
    size = file.readUInt32LE(at + 8);
  }
  if (start < 0 || start + 28 > file.length) return null;
  const width = file.readUInt16LE(start + 20), height = file.readUInt16LE(start + 22);
  const depth = file.readUInt16LE(start + 24), format = file.readUInt8(start + 26);
  if (!width || !height || width > MAX_SIDE || height > MAX_SIDE || depth > 1) return null;
  // The image itself follows the resource blocks.
  const pixels = file.subarray(start + size);
  if (format === FORMATS.PNG_RGBA8888 || format === FORMATS.PNG_DXT5) {
    const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    const at = pixels.lastIndexOf(signature);
    if (at < 0 || typeof decodePng !== 'function') return null;
    const image = decodePng(pixels.subarray(at));
    return image?.width && image?.height && image.data?.length >= image.width * image.height * 4 ? image : null;
  }
  let data = null;
  if (format === FORMATS.DXT1 || format === FORMATS.DXT5) {
    data = decodeBlocks(pixels, width, height, format === FORMATS.DXT5);
    // The texture compiler notes the conversion in the resource info ahead of the data block.
    if (data && format === FORMATS.DXT5 && file.subarray(0, start).includes('YCoCg')) fromYCoCg(data);
  }
  else if (format === FORMATS.RGBA8888 || format === FORMATS.BGRA8888) {
    const bytes = width * height * 4;
    if (pixels.length < bytes) return null;
    data = Buffer.from(pixels.subarray(pixels.length - bytes));
    if (format === FORMATS.RGBA8888) for (let i = 0; i < data.length; i += 4) { const r = data[i]; data[i] = data[i + 2]; data[i + 2] = r; }
  }
  return data ? { width, height, data, pixelFormat: 'bgra' } : null;
}

/** The hero and style of a portrait name stem, by the longest matching hero name. */
function styleOf(stem, heroNames) {
  for (const hero of heroNames) {
    if (!stem.startsWith(`${hero}_`)) continue;
    const variant = stem.slice(hero.length + 1);
    return /^[a-z0-9_]{1,40}$/.test(variant) ? { hero, variant } : null;
  }
  return null;
}

/**
 * Arcana, persona and other style portraits for known heroes (any number per hero): [{ heroId, variant, width,
 * height, data, pixelFormat }]. Empty when Dota or its files can't be read.
 * decodePng turns a PNG buffer into { width, height, data (BGRA) }.
 */
async function readPortraitVariants(installation, heroes, { decodePng } = {}) {
  if (!installation?.gamePath) return [];
  const directory = path.join(installation.gamePath, 'pak01_dir.vpk');
  const ids = new Map((Array.isArray(heroes) ? heroes : []).map(hero => [String(hero?.name || '').replace(/^npc_dota_hero_/, ''), hero?.id])
    .filter(([name, id]) => name && Number.isInteger(id)));
  const heroNames = [...ids.keys()].sort((a, b) => b.length - a.length);
  // A hero's own standard portrait is never a style of a hero with a shorter name.
  const style = name => { const match = PORTRAIT.exec(name); return match && !ids.has(match[1]) ? styleOf(match[1], heroNames) : null; };
  let listing;
  try { listing = await vpkEntries(directory, FOLDER, 'vtex_c', name => Boolean(style(name))); } catch { return []; }
  const result = [];
  for (const entry of listing.entries) {
    const { hero, variant } = style(entry.name);
    const heroId = ids.get(hero);
    try {
      const image = decodeTexture(await entryData(directory, listing.dataStart, entry), decodePng);
      if (image) result.push({ heroId, variant, ...image });
    } catch { /* One unreadable portrait does not stop the others. */ }
  }
  return result;
}

// Use the same read-only texture path for the small item images in the HUD.
// Index the archive once and decode only items present in a timing report.
function createItemIcons(installation, nativeImage) {
  const directory = installation?.gamePath && path.join(installation.gamePath, 'pak01_dir.vpk');
  const cache = new Map();
  let listing;
  async function read(key) {
    if (!directory || !/^[a-z0-9_]+$/.test(key)) return null;
    listing ||= vpkEntries(directory, 'panorama/images/items', 'vtex_c', name => name.endsWith('_png'));
    const { entries, dataStart } = await listing;
    const entry = entries.find(row => row.name === key + '_png');
    if (!entry) return null;
    const decoded = decodeTexture(await entryData(directory, dataStart, entry), buffer => {
      const image = nativeImage.createFromBuffer(buffer);
      return { ...image.getSize(), data: image.toBitmap() };
    });
    if (!decoded) return null;
    const { width, height, data } = decoded;
    return nativeImage.createFromBitmap(data, { width, height }).resize({ width: 64 }).toDataURL();
  }
  return key => {
    if (!cache.has(key)) cache.set(key, read(key).catch(() => null));
    return cache.get(key);
  };
}

module.exports = { readPortraitVariants, decodeTexture, vpkEntries, createItemIcons };
