'use strict';

// Keeps public ranked matches for the current patch on disk, so every launch
// adds to the sample instead of starting over. Changing patch starts a new file.
const fs = require('node:fs');
const path = require('node:path');
const { createMatchTable, recordFromRow } = require('../core/match-table.cjs');

const MAGIC = 'DDMS';
const VERSION = 1;
const HEADER_BYTES = 64;
const PATCH_NAME = /^\d+\.\d+[a-z]?$/;

function createMatchStore({ file, maxMatches = 200000 } = {}) {
  if (!file) throw new TypeError('A store file is required.');
  let patch = null;
  let table = createMatchTable();
  let updatedAt = null;
  let revision = 0;

  function load() {
    try {
      const buffer = fs.readFileSync(file);
      if (buffer.length < HEADER_BYTES || buffer.toString('latin1', 0, 4) !== MAGIC || buffer.readUInt16LE(4) !== VERSION) return false;
      const since = buffer.readUInt32LE(8);
      const name = buffer.toString('latin1', 12, 36).replace(/\0+$/, '');
      const savedAt = buffer.readDoubleLE(40);
      if (!PATCH_NAME.test(name) || !since) return false;
      const next = createMatchTable(Math.floor((buffer.length - HEADER_BYTES) / 34) + 16);
      next.addBuffer(buffer.subarray(HEADER_BYTES));
      next.trim(maxMatches, since);
      patch = { name, since };
      table = next;
      updatedAt = Number.isFinite(savedAt) && savedAt > 0 ? new Date(savedAt).toISOString() : null;
      return true;
    } catch {
      return false;
    }
  }

  function save() {
    if (!patch) return;
    const header = Buffer.alloc(HEADER_BYTES);
    header.write(MAGIC, 0, 'latin1');
    header.writeUInt16LE(VERSION, 4);
    header.writeUInt32LE(patch.since, 8);
    header.write(patch.name.slice(0, 24), 12, 'latin1');
    const now = Date.now();
    header.writeDoubleLE(now, 40);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.tmp`;
    fs.writeFileSync(temp, Buffer.concat([header, table.toBuffer()]));
    fs.renameSync(temp, file);
    updatedAt = new Date(now).toISOString();
  }

  /** Start over for a new patch (the old file is replaced on the next save). */
  function reset(next) {
    if (!next || !PATCH_NAME.test(next.name) || !Number.isSafeInteger(next.since) || next.since <= 0) throw new TypeError('Invalid patch.');
    patch = { name: next.name, since: next.since };
    table = createMatchTable();
    updatedAt = null;
  }

  /** Add explorer or public-match rows; returns the number of new matches. */
  function addRows(rows) {
    if (!patch) return 0;
    const inserted = [];
    for (const row of Array.isArray(rows) ? rows : []) {
      if (!(row?.start_time >= patch.since)) continue;
      const record = recordFromRow(row);
      if (record && table.add(record)) inserted.push(record.matchId);
    }
    table.trim(maxMatches, patch.since);
    const added = inserted.filter(id => table.has(id)).length;
    if (added) revision++;
    return added;
  }

  return {
    load, save, reset, addRows,
    samePatch: other => Boolean(patch && other) && other.name === patch.name && other.since === patch.since,
    patch: () => patch && { ...patch },
    table: () => table,
    size: () => table.size,
    full: () => table.size >= maxMatches,
    revision: () => revision,
    updatedAt: () => updatedAt,
  };
}

module.exports = { createMatchStore };
