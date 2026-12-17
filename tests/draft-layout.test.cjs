const test = require('node:test');
const assert = require('node:assert/strict');
const { PALETTE, detectDraftLayout, detectLockedSlots, detectCalibratedDraft } = require('../core/draft-layout.cjs');

// The ten bar colours of a real capture with Windows HDR on: clipped and shifted, the two
// Radiant cyans nearly alike, magenta and dark green far from the older clipped values.
const HDR_COLOURS = [[27,194,252],[6,230,253],[251,42,250],[253,240,4],[249,172,4],
  [240,223,242],[240,236,120],[31,223,239],[11,192,74],[238,175,8]];

function fixture(width, height, locks = Array(10).fill(true), offset = 0, palette = PALETTE) {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < data.length; i += 4) { data[i] = 23; data[i + 1] = 29; data[i + 2] = 33; data[i + 3] = 255; }
  const w = Math.floor(Math.min(height * 0.098, width * 0.052));
  const step = Math.round(w * 1.16), gap = Math.round(w * 2.8), span = step * 8 + w + gap;
  const left = Math.round((width - span) / 2);
  for (let id = 0; id < 10; id++) {
    const x = left + (id < 5 ? id * step : (id - 5) * step + step * 4 + gap);
    const y = offset + (locks[id] ? 0 : Math.round(w * 0.67));
    for (let row = y; row < y + Math.max(2, Math.round(height * 0.004)); row++) for (let col = x; col < x + w; col++) {
      const i = (row * width + col) * 4; data.set([...palette[id],255], i);
    }
  }
  return { data, width, height, pixelFormat: 'rgba' };
}
test('detects complete ordered player strips across resolutions and aspect ratios', () => {
  for (const [width,height] of [[1280,720],[1920,1080],[2560,1440],[1920,1200],[2560,1080],[3440,1440],[3840,1080]]) {
    const frame = fixture(width,height), result = detectDraftLayout(frame);
    assert(result.detected, `${width}x${height}: ${result.reason}`);
    assert.equal(result.calibration.slots.length,10);
    assert.equal(result.lockedSlots.length,10);
    assert.equal(result.calibration.lockMode,'visual-cues');
    assert(result.calibration.slots.every(slot=>!slot.confirmedOnly));
    assert.equal(detectLockedSlots(frame,result.calibration).length,10);
  }
});
test('an HDR capture with shifted player colours yields the same strip, read as clipped video', () => {
  const locks = [true, false, true, true, true, true, true, true, false, true];
  const sdr = detectDraftLayout(fixture(1920, 1080, locks));
  assert.equal(sdr.brightCapture, false);
  const hdr = detectDraftLayout(fixture(1920, 1080, locks, 0, HDR_COLOURS));
  assert(hdr.detected, hdr.reason);
  assert.equal(hdr.brightCapture, true);
  assert.deepEqual(hdr.lockedSlots, sdr.lockedSlots);
  hdr.calibration.slots.forEach((slot, i) => assert.ok(Math.abs(slot.x - sdr.calibration.slots[i].x) * 1920 <= 3, `slot ${i} moved`));
});
test('the two Radiant cyans of an HDR capture are told apart by position, not colour', () => {
  const same = HDR_COLOURS.map((rgb, id) => id < 2 ? [12, 215, 252] : rgb);
  const swapped = HDR_COLOURS.map((rgb, id) => id < 2 ? HDR_COLOURS[1 - id] : rgb);
  for (const locks of [Array(10).fill(true), Array(10).fill(false)]) for (const palette of [same, swapped]) {
    const reference = detectDraftLayout(fixture(1920, 1080, locks, 0, HDR_COLOURS));
    const result = detectDraftLayout(fixture(1920, 1080, locks, 0, palette));
    assert(result.detected, result.reason);
    result.calibration.slots.forEach((slot, i) => assert.ok(Math.abs(slot.x - reference.calibration.slots[i].x) * 1920 <= 3, `slot ${i} moved`));
  }
});
test('bottom player bars are previews rather than confirmed picks', () => {
  const frame = fixture(1920,1080,Array(10).fill(false));
  const result=detectDraftLayout(frame);
  assert(result.detected,result.reason);
  assert.equal(result.lockedSlots.length,0);
});
test('mixed preview and confirmed slots preserve each physical slot', () => {
  const locks=[false,true,false,true,true,true,false,true,true,false];
  const result=detectDraftLayout(fixture(1920,1080,locks));
  assert(result.detected,result.reason);
  assert.deepEqual(result.lockedSlots.map(s=>(s.team==='dire'?5:0)+s.index),locks.flatMap((lock,id)=>lock?[id]:[]));
});
test('ordinary screens and incomplete colour strips never produce a draft layout', () => {
  const frame=fixture(1280,720);
  frame.data.fill(30);
  assert.equal(detectDraftLayout(frame).detected,false);
  assert.equal(detectDraftLayout({}).detected,false);
  const missing=fixture(1280,720);
  for(let y=0;y<80;y++)for(let x=0;x<400;x++)missing.data.fill(20,(y*1280+x)*4,(y*1280+x)*4+4);
  assert.equal(detectDraftLayout(missing).detected,false);
});

test('saved automatic artwork geometry also verifies complete locked, preview and mixed strips', () => {
  for (const size of [[1280,720],[1920,1080],[1920,1200],[3440,1440]]) for (const locks of [Array(10).fill(true),Array(10).fill(false),[true,false,true,false,true,false,true,false,true,false]]) {
    const frame = fixture(...size, locks), automatic = detectDraftLayout(frame);
    const result = detectCalibratedDraft(frame, automatic.calibration);
    assert(result.detected, `${size}: ${result.reason}`);
    assert.deepEqual(result.lockedSlots.map(slot => (slot.team === 'dire' ? 5 : 0) + slot.index), locks.flatMap((locked, index) => locked ? [index] : []));
  }
});

function paint(frame, x, y, width, height, rgba) {
  for (let row = y; row < y + height; row++) for (let col = x; col < x + width; col++) frame.data.set(rgba, (row * frame.width + col) * 4);
}
function manualFixture(locks = [true,false,true,false,true,false,true,false,true,false]) {
  const width = 1600, height = 900;
  const frame = { width, height, pixelFormat: 'rgba', data: new Uint8Array(width * height * 4) };
  for (let i = 0; i < frame.data.length; i += 4) frame.data.set([23,29,33,255], i);
  const xs = [110,230,330,440,540,870,1000,1110,1250,1370], widths = [74,88,68,80,76,84,72,90,70,82];
  const slots = [], bars = [];
  for (let id = 0; id < 10; id++) {
    const x = xs[id], y = 12 + id % 3, w = widths[id], h = 48 + id % 4 * 2;
    const barY = locks[id] ? y - 5 : y + h - 3;
    paint(frame, x, barY, w, 4, [...PALETTE[id],255]);
    bars.push({x,y:barY,width:w,height:4});
    slots.push({ team: id < 5 ? 'radiant' : 'dire', index: id % 5, x:x/width,y:y/height,width:w/width,height:h/height,confirmedOnly:false });
  }
  return { frame, calibration:{version:1,aspectRatio:width/height,slots}, bars, locks };
}

test('manual visibility fallback permits nonuniform spacing and sizes that automatic detection rejects', () => {
  const {frame, calibration, locks} = manualFixture();
  assert.equal(detectDraftLayout(frame).detected, false);
  const result = detectCalibratedDraft(frame, calibration);
  assert(result.detected,result.reason);
  assert.deepEqual(result.lockedSlots.map(slot=>(slot.team==='dire'?5:0)+slot.index),locks.flatMap((locked,index)=>locked?[index]:[]));
});

test('manual fallback requires ten unique correct physical slots and a matching window aspect', () => {
  const {frame, calibration} = manualFixture();
  const check = updated => assert.equal(detectCalibratedDraft(frame,updated).detected,false);
  check({...calibration, slots:calibration.slots.slice(1)});
  check({...calibration, slots:[calibration.slots[0],...calibration.slots.slice(0,9)]});
  check({...calibration, aspectRatio:4/3});
  check({...calibration, slots:calibration.slots.map((slot,id)=>id===0?{...slot,x:0.98}:slot)});
  check({...calibration, slots:calibration.slots.map((slot,id)=>id===0?{...slot,y:0.2}:slot)});
  check({...calibration, slots:calibration.slots.map((slot,id)=>id===0?{...slot,y:0.09,height:0.012}:slot)});
});

test('names, misplaced colours, partial, huge or transparent bands do not verify a manual draft', () => {
  const changes = [
    ({frame,bars})=>paint(frame,bars[0].x,bars[0].y,bars[0].width,bars[0].height,[23,29,33,255]),
    ({frame,bars})=>paint(frame,bars[0].x,bars[0].y,bars[0].width,bars[0].height,[...PALETTE[1],255]),
    ({frame,bars})=>paint(frame,bars[0].x,bars[0].y,Math.ceil(bars[0].width*0.5),bars[0].height,[23,29,33,255]),
    ({frame,bars})=>paint(frame,bars[0].x,bars[0].y,bars[0].width,35,[...PALETTE[0],255]),
    ({frame,bars})=>paint(frame,bars[0].x-100,bars[0].y,300,bars[0].height,[...PALETTE[0],255]),
    ({frame,bars})=>paint(frame,bars[0].x,bars[0].y,bars[0].width,bars[0].height,[...PALETTE[0],0]),
    ({calibration})=>{calibration.slots[0]={...calibration.slots[0],y:80/900,height:20/900};},
    ({frame,bars,calibration})=>{
      paint(frame,bars[0].x,bars[0].y,bars[0].width,bars[0].height,[23,29,33,255]);
      calibration.slots[0]={...calibration.slots[0],y:82/900,height:48/900};
      paint(frame,bars[0].x,130,bars[0].width,100,[...PALETTE[0],255]);
    },
  ];
  for (const change of changes) {
    const input = manualFixture(); change(input);
    assert.equal(detectCalibratedDraft(input.frame,input.calibration).detected,false);
  }
});

test('manual fallback rejects simultaneous top and bottom strips rather than guessing a lock', () => {
  const input = manualFixture(Array(10).fill(true)), first=input.bars[0], slot=input.calibration.slots[0];
  paint(input.frame,first.x,Math.round((slot.y+slot.height)*input.frame.height)-3,first.width,4,[...PALETTE[0],255]);
  const result=detectCalibratedDraft(input.frame,input.calibration);
  assert.equal(result.detected,false);
  assert.match(result.reason,/ambiguous/);
  assert.deepEqual(result.lockedSlots,[]);
});
test('a badge covering part of one colour bar neither hides the strip nor shifts its slot', () => {
  const locks = [true, true, false, true, true, true, false, true, true, true];
  const clean = detectDraftLayout(fixture(1728, 1080, locks));
  assert(clean.detected, clean.reason);
  // The orange "i" badge on a player card hides the left of that player's colour bar.
  const frame = fixture(1728, 1080, locks), color = PALETTE[6], xs = [], rows = new Set();
  for (let i = 0; i < frame.data.length; i += 4) {
    if (frame.data[i] !== color[0] || frame.data[i + 1] !== color[1] || frame.data[i + 2] !== color[2]) continue;
    xs.push((i / 4) % frame.width); rows.add(Math.floor(i / 4 / frame.width));
  }
  const left = Math.min(...xs), width = Math.max(...xs) - left + 1;
  for (const y of rows) for (let x = left; x < left + Math.round(width * 0.3); x++) frame.data.set([23, 29, 33, 255], (y * frame.width + x) * 4);
  const covered = detectDraftLayout(frame);
  assert(covered.detected, covered.reason);
  assert.deepEqual(covered.lockedSlots, clean.lockedSlots);
  covered.calibration.slots.forEach((slot, i) => {
    assert.ok(Math.abs(slot.x - clean.calibration.slots[i].x) * frame.width <= 2, `slot ${i} moved`);
    assert.ok(Math.abs(slot.width - clean.calibration.slots[i].width) * frame.width <= 2, `slot ${i} changed width`);
  });
});
