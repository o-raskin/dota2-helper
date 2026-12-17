'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const dir = path.join(root, 'release', 'Draft Desk-win32-x64');
const exe = path.join(dir, 'Draft Desk.exe');
assert(fs.statSync(exe).size > 0, 'Windows executable missing');
const archive = fs.readFileSync(path.join(dir, 'resources', 'app.asar'));
const header = JSON.parse(archive.toString('utf8', 16, 16 + archive.readUInt32LE(12)));
const offset = 8 + archive.readUInt32LE(4);
const folders = ['core', 'data', 'electron', 'ui'];
assert.deepEqual(Object.keys(header.files).sort(), [...folders, 'package.json'].sort(), 'only runtime files belong in the package');
const files = ['package.json'];
for (const folder of folders) {
  for (const file of fs.readdirSync(path.join(root, folder), { recursive: true })) {
    const name = path.join(folder, file);
    if (fs.statSync(path.join(root, name)).isFile()) files.push(name);
  }
}
for (const name of files) {
  const entry = name.split(path.sep).reduce((node, part) => node.files?.[part] || {}, header);
  const start = offset + Number(entry.offset);
  const bytes = archive.subarray(start, start + entry.size);
  const source = fs.readFileSync(path.join(root, name));
  if (name === 'package.json') {
    // Packager strips build metadata and serializes the runtime manifest.
    const { scripts, devDependencies, packageManager, private: isPrivate, ...manifest } = JSON.parse(source);
    assert.deepEqual(JSON.parse(bytes), manifest, 'Incorrect packaged manifest');
  } else {
    assert(bytes.equals(source), 'Missing or outdated package file: ' + name);
  }
}
console.log('Verified', files.length, 'runtime files including OCR and hero portraits.');
const run = spawnSync(process.execPath, [path.join(__dirname, 'smoke.cjs')], {
  cwd: root, stdio: 'inherit',
  env: { ...process.env, DRAFTDESK_SMOKE_BACKGROUND: '1', DRAFTDESK_EXECUTABLE: exe }
});
if (run.error) throw run.error;
process.exitCode = run.status ?? 1;
