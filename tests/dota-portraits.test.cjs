'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readPortraitVariants, decodeTexture } = require('../electron/dota-portraits.cjs');

/** A compiled Source 2 texture: resource header, block table, optional info block, DATA block, then the image. */
function texture({ width, height, format, pixels, info = '', depth = 1 }) {
  const header = Buffer.alloc(40);
  header.writeUInt16LE(1, 0);
  header.writeUInt16LE(width, 20); header.writeUInt16LE(height, 22); header.writeUInt16LE(depth, 24);
  header.writeUInt8(format, 26); header.writeUInt8(1, 27);
  const infoBlock = Buffer.from(info, 'ascii'), blocks = info ? 2 : 1;
  const infoStart = 16 + blocks * 12, dataStart = infoStart + infoBlock.length;
  const file = Buffer.alloc(dataStart + header.length);
  file.writeUInt32LE(file.length + pixels.length, 0);
  file.writeUInt16LE(12, 4);
  file.writeUInt32LE(8, 8);
  file.writeUInt32LE(blocks, 12);
  let at = 16;
  if (info) {
    file.write('REDI', at, 'ascii'); file.writeUInt32LE(infoStart - (at + 4), at + 4); file.writeUInt32LE(infoBlock.length, at + 8);
    infoBlock.copy(file, infoStart); at += 12;
  }
  file.write('DATA', at, 'ascii'); file.writeUInt32LE(dataStart - (at + 4), at + 4); file.writeUInt32LE(header.length, at + 8);
  header.copy(file, dataStart);
  return Buffer.concat([file, pixels]);
}
const solid = (width, height, bgra) => Buffer.concat(Array.from({ length: width * height }, () => Buffer.from(bgra)));

test('decodes the texture formats Dota uses for hero portraits', () => {
  // Raw pixels: the largest mip level is stored last.
  const bgra = decodeTexture(texture({ width: 2, height: 2, format: 28, pixels: Buffer.concat([Buffer.alloc(4, 7), solid(2, 2, [1, 2, 3, 255])]) }));
  assert.deepEqual({ ...bgra, data: [...bgra.data] }, { width: 2, height: 2, data: [...solid(2, 2, [1, 2, 3, 255])], pixelFormat: 'bgra' });
  const rgba = decodeTexture(texture({ width: 2, height: 2, format: 4, pixels: solid(2, 2, [10, 20, 30, 255]) }));
  assert.deepEqual([...rgba.data.subarray(0, 4)], [30, 20, 10, 255]);

  // DXT1: one 4x4 block, red and blue end points; pixel 1 uses the second colour.
  const dxt1 = Buffer.alloc(8);
  dxt1.writeUInt16LE(0xf800, 0); dxt1.writeUInt16LE(0x001f, 2); dxt1.writeUInt32LE(0b0100, 4);
  const one = decodeTexture(texture({ width: 4, height: 4, format: 1, pixels: dxt1 }));
  assert.deepEqual([...one.data.subarray(0, 8)], [0, 0, 255, 255, 255, 0, 0, 255]);

  // DXT5 holding YCoCg: Co and Cg in red and green, luma in alpha.
  const dxt5 = Buffer.alloc(16);
  dxt5[0] = 100; dxt5[1] = 100; dxt5.writeUInt16LE(0x8400, 8); dxt5.writeUInt16LE(0x8400, 10);
  const plain = decodeTexture(texture({ width: 4, height: 4, format: 2, pixels: dxt5 }));
  assert.deepEqual([...plain.data.subarray(0, 4)], [0, 130, 132, 100]);
  const ycocg = decodeTexture(texture({ width: 4, height: 4, format: 2, pixels: dxt5, info: 'compiler: YCoCg conversion' }));
  assert.deepEqual([...ycocg.data.subarray(0, 4)], [94, 102, 102, 255]);

  // Embedded PNG: handed to the caller's decoder from its signature on.
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('rest')]);
  let received = null;
  const decoded = decodeTexture(texture({ width: 2, height: 1, format: 16, pixels: Buffer.concat([Buffer.from('xx'), png]) }),
    buffer => { received = buffer; return { width: 2, height: 1, data: Buffer.alloc(8, 9), pixelFormat: 'bgra' }; });
  assert.deepEqual(received, png);
  assert.equal(decoded.width, 2);
  assert.equal(decodeTexture(texture({ width: 2, height: 1, format: 16, pixels: png })), null, 'no PNG decoder, no image');

  assert.equal(decodeTexture(texture({ width: 2, height: 2, format: 99, pixels: Buffer.alloc(16) })), null);
  assert.equal(decodeTexture(texture({ width: 2, height: 2, format: 28, pixels: Buffer.alloc(15) })), null);
  assert.equal(decodeTexture(texture({ width: 2, height: 2, format: 28, pixels: Buffer.alloc(16), depth: 2 })), null);
  assert.equal(decodeTexture(Buffer.alloc(8)), null);
});

/** A version 2 VPK: the directory file with its tree and inline data, plus archive 000. */
function writeVpk(directory, files) {
  const tree = [], inline = [], archive = [];
  let inlineSize = 0, archiveSize = 0;
  const cstring = text => Buffer.from(`${text}\0`, 'utf8');
  for (const ext of [...new Set(files.map(file => file.ext))]) {
    tree.push(cstring(ext));
    for (const folder of [...new Set(files.filter(file => file.ext === ext).map(file => file.folder))]) {
      tree.push(cstring(folder));
      for (const file of files.filter(item => item.ext === ext && item.folder === folder)) {
        const entry = Buffer.alloc(18), preload = file.where === 'preload' ? file.data : Buffer.alloc(0);
        entry.writeUInt16LE(preload.length, 4);
        entry.writeUInt16LE(file.where === 'archive' ? 0 : 0x7fff, 6);
        entry.writeUInt32LE(file.where === 'archive' ? archiveSize : inlineSize, 8);
        entry.writeUInt32LE(file.where === 'preload' ? 0 : file.data.length, 12);
        entry.writeUInt16LE(0xffff, 16);
        if (file.where === 'archive') { archive.push(file.data); archiveSize += file.data.length; }
        else if (file.where !== 'preload') { inline.push(file.data); inlineSize += file.data.length; }
        tree.push(cstring(file.name), entry, preload);
      }
      tree.push(Buffer.from([0]));
    }
    tree.push(Buffer.from([0]));
  }
  tree.push(Buffer.from([0]));
  const body = Buffer.concat(tree), header = Buffer.alloc(28);
  header.writeUInt32LE(0x55aa1234, 0); header.writeUInt32LE(2, 4); header.writeUInt32LE(body.length, 8); header.writeUInt32LE(inlineSize, 12);
  fs.writeFileSync(path.join(directory, 'pak01_dir.vpk'), Buffer.concat([header, body, ...inline]));
  fs.writeFileSync(path.join(directory, 'pak01_000.vpk'), Buffer.concat(archive));
}

test('reads every style portrait of known heroes from the Dota files, wherever the VPK stores it', async t => {
  const gamePath = fs.mkdtempSync(path.join(os.tmpdir(), 'draftdesk-vpk-'));
  t.after(() => fs.rmSync(gamePath, { recursive: true, force: true }));
  const heroes = [{ id: 1, name: 'npc_dota_hero_foo' }, { id: 2, name: 'npc_dota_hero_foo_bar' }, { id: 3, name: 'npc_dota_hero_nevermore' }];
  const portrait = shade => texture({ width: 8, height: 8, format: 28, pixels: solid(8, 8, [shade, shade, shade, 255]) });
  const folder = 'panorama/images/heroes';
  writeVpk(gamePath, [
    { ext: 'vtex_c', folder, name: 'npc_dota_hero_foo_png', data: portrait(1), where: 'dir' },
    { ext: 'vtex_c', folder, name: 'npc_dota_hero_foo_bar_png', data: portrait(2), where: 'dir' },
    { ext: 'vtex_c', folder, name: 'npc_dota_hero_foo_alt1_png', data: portrait(11), where: 'dir' },
    { ext: 'vtex_c', folder, name: 'npc_dota_hero_foo_bar_persona1_png', data: portrait(22), where: 'archive' },
    { ext: 'vtex_c', folder, name: 'npc_dota_hero_nevermore_carnival_png', data: portrait(33), where: 'preload' },
    { ext: 'vtex_c', folder, name: 'npc_dota_hero_creep_dire_png', data: portrait(44), where: 'dir' },
    { ext: 'vtex_c', folder, name: 'npc_dota_hero_foo_broken_png', data: Buffer.from('not a texture'), where: 'dir' },
    { ext: 'vtex_c', folder: `${folder}/selection`, name: 'npc_dota_hero_foo_alt2_png', data: portrait(55), where: 'dir' },
    { ext: 'txt', folder, name: 'npc_dota_hero_foo_alt3_png', data: Buffer.from('text'), where: 'dir' },
  ]);
  const variants = await readPortraitVariants({ gamePath }, heroes);
  assert.deepEqual(variants.map(item => [item.heroId, item.variant, item.width, item.data[0]]).sort((a, b) => a[0] - b[0]),
    [[1, 'alt1', 8, 11], [2, 'persona1', 8, 22], [3, 'carnival', 8, 33]]);
  assert.ok(variants.every(item => item.pixelFormat === 'bgra' && item.data.length === 8 * 8 * 4));

  assert.deepEqual(await readPortraitVariants(null, heroes), []);
  assert.deepEqual(await readPortraitVariants({ gamePath: path.join(gamePath, 'missing') }, heroes), []);
  fs.writeFileSync(path.join(gamePath, 'pak01_dir.vpk'), Buffer.from('not a vpk at all, just text'));
  assert.deepEqual(await readPortraitVariants({ gamePath }, heroes), []);
});
