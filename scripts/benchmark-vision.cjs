'use strict';
// Development/fixture tool only. The runtime recognizer has no image dependency.
// Set DRAFTDESK_TEST_SHARP to the local sharp module path if not installed here.
const fs = require('node:fs/promises');
const path = require('node:path');
const zlib = require('node:zlib');
const { performance } = require('node:perf_hooks');
const vision = require('../core/vision.cjs');

const ROOT = path.resolve(__dirname, '..');
const FIXTURE = path.join(ROOT, 'tests', 'vision-fixtures.json.gz');
const X = [192,302,412,522,632,976,1086,1196,1306,1416];
const EXPECTED = [5,8,26,47,42,37,6,49,30,35];

async function loadPortraitFixture(sharp, imagePath) {
  const { data, info } = await sharp(imagePath).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const frame = { width: info.width, height: info.height, data, pixelFormat: 'rgba' };
  const heroes = require('../data/heroes.json');
  const templates = await Promise.all(heroes.map(async hero => {
    const decoded = await sharp(path.join(ROOT, 'ui', 'assets', 'heroes', `${hero.id}.png`))
      .ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    return { heroId: hero.id, width: decoded.info.width, height: decoded.info.height, data: decoded.data, pixelFormat: 'rgba' };
  }));
  return { frame, templates, crops: X.map((x, i) => ({ expected: EXPECTED[i], box: { x, y: 6, width: 96, height: 50 } })) };
}

function benchmark({ frame, templates, crops }) {
  const prepared = vision.prepareTemplates(templates);
  const started = performance.now();
  const rows = crops.map(({ expected, box }) => {
    const found = vision.matchPortrait(frame, prepared, { box, debug: true });
    return { expected, ...found };
  });
  const detailedMs = performance.now() - started;
  const warmStarted = performance.now();
  for (let i = 0; i < 3; i++) for (const { box } of crops) vision.matchPortrait(frame, prepared, { box });
  return { templateCount: templates.length, rows, detailedMs: Math.round(detailedMs), warmTenSlotsMs: Math.round((performance.now() - warmStarted) / 3) };
}

async function writeFixture(sharp, input) {
  // Store cropped artwork only, without names, Steam IDs, chat or other UI.
  const crops = [];
  for (const { expected, box } of input.crops) {
    const decoded = await sharp(input.frame.data, { raw: { width: input.frame.width, height: input.frame.height, channels: 4 } })
      .extract({ left: box.x, top: box.y, width: box.width, height: box.height }).raw().toBuffer();
    crops.push({ expected, width: box.width, height: box.height, data: decoded.toString('base64'), pixelFormat: 'rgba' });
  }
  const templates = [];
  for (const template of input.templates) {
    const decoded = await sharp(template.data, { raw: { width: template.width, height: template.height, channels: 4 } })
      .resize(128,72).raw().toBuffer();
    templates.push({ heroId: template.heroId, width: 128, height: 72, data: decoded.toString('base64'), pixelFormat: 'rgba' });
  }
  const negativeCrops = [];
  for (const box of [{ left: 780, top: 8, width: 145, height: 50 }, { left: 1030, top: 145, width: 440, height: 38 }]) {
    const decoded = await sharp(input.frame.data, { raw: { width: input.frame.width, height: input.frame.height, channels: 4 } }).extract(box).raw().toBuffer();
    negativeCrops.push({ width: box.width, height: box.height, data: decoded.toString('base64'), pixelFormat: 'rgba' });
  }
  const fixture = { version: 1, note: 'Visible confirmed-pick artwork and generic timer/heading negatives from a private All Pick bot lobby; player names and unrelated UI excluded. Portrait templates from bundled Steam CDN assets.', crops, negativeCrops, templates };
  await fs.writeFile(FIXTURE, zlib.gzipSync(JSON.stringify(fixture), { level: 9 }));
}

async function main() {
  const sharp = require(process.env.DRAFTDESK_TEST_SHARP || 'sharp');
  const input = await loadPortraitFixture(sharp, process.argv.find(arg => /\.(?:png|jpe?g)$/i.test(arg)) || path.join(ROOT, 'artifacts', 'vision', 'strategy-confirmed.jpg'));
  if (!process.argv.includes('--manual-crops')) {
    const detected = require('../core/draft-layout.cjs').detectDraftLayout(input.frame);
    if (!detected.detected) throw new Error(detected.reason);
    input.crops = detected.calibration.slots.map((slot, i) => ({ expected: EXPECTED[i], box: {
      x: Math.floor(slot.x * input.frame.width), y: Math.floor(slot.y * input.frame.height),
      width: Math.ceil((slot.x + slot.width) * input.frame.width) - Math.floor(slot.x * input.frame.width),
      height: Math.ceil((slot.y + slot.height) * input.frame.height) - Math.floor(slot.y * input.frame.height),
    } }));
  }
  console.log(JSON.stringify(benchmark(input), null, 2));
  if (process.argv.includes('--write-fixture')) { await writeFixture(sharp, input); console.log(`Saved ${FIXTURE}`); }
}
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { loadPortraitFixture, benchmark, writeFixture };
