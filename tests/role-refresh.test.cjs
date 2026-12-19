'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { createMatchStore } = require('../electron/match-store.cjs');
const { topUpStore, buildMeta } = require('../electron/draft-stats.cjs');
const { parsePositions, parseHigh, fetchFeeds } = require('../electron/position-feeds.cjs');
const { recommend, recommendMeta, buildPrompt, buildBrief } = require('../core/engine.cjs');
const { signals } = require('../core/role-meta.cjs');
const heroes = require('../data/heroes.json');
const day = 86400, now = 1800000000;
const patch = { name: '7.42a', since: now - 10 * day };
const row = (id, time, rank = 55) => ({ match_id:id, start_time:time, avg_rank_tier:rank, radiant_win:id % 2 === 0,
  radiant_team:[1,2,3,4,5], dire_team:[6,7,8,9,10] });
test('a full store rotates, persists at the same size and rejects duplicate rows', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'desk-rolling-'));
  t.after(() => fs.rmSync(dir,{ recursive:true,force:true }));
  const options = { file:path.join(dir,'store'), maxMatches:4 };
  const store = createMatchStore(options);
  store.reset(patch);
  store.addRows([row(1,now-day),row(2,now-day+1),row(3,now-day+2),row(4,now-2*day)]);
  store.save();
  const version = store.revision();
  t.mock.method(global,'fetch',async url => {
    const sql = decodeURIComponent(url);
    if (!sql.includes('generate_series')) assert.match(sql,/9000001/);
    const rows = sql.includes('generate_series') ? [{ probe:9000001,t:now },{probe:2,t:patch.since}] :
      [row(5,now-900),row(5,now-900),row(6,now+60)];
    return Response.json({rows});
  });
  assert.equal(await topUpStore(store,patch,{now}),1);
  assert.equal(store.size(),4);
  assert.ok(store.revision()>version);
  store.save();
  const copy = createMatchStore(options);
  assert.ok(copy.load());
  assert.equal(copy.addRows([row(5,now-900),row(1,now-day)]),0);
  assert.deepEqual([1,2,3,4,5,6].map(id=>copy.table().has(id)),[false,true,true,true,true,false]);
  assert.deepEqual(copy.table().aggregate(),store.table().aggregate());
});
test('rolling windows use the clock, correct rank and patch, with no shared boundary day', () => {
  const store = createMatchStore({file:'unused'});
  store.reset(patch);
  const times = [now-3*day, now-3*day-1, now-6*day, now-7*day, now-7*day-1, now+10];
  store.addRows(times.flatMap((time,i) => Array.from({length:40},(_,n)=>row(1+i*40+n,time))));
  store.addRows([row(500,now-900,82),row(501,patch.since-1)]);
  const meta = buildMeta(store.table(),{patch,rankTier:51,minBandMatches:150,now});
  assert.equal(meta.matches,200);
  assert.deepEqual(meta.windows,{three:40,seven:160,previous:80,asOf:now});
  assert.equal(meta.trends[5].three.games,40);
  assert.equal(meta.trends[5].three.wins,20);
  assert.equal(meta.trends[5].three.presence,1);
});
const sample = rate => ({ games:10000,rate });
const scoped = {
  patch:patch.name,matches:50000, heroes:[5,26].map(heroId=>({heroId,games:5000,wins:2500})),
  position:{rows:{5:{4:sample(46),5:sample(54)},26:{4:sample(53),5:sample(47)}}},
  high:{days:28,rows:{5:{5:sample(53)}}},
  windows:{three:1000,previous:1000},trends:{5:{three:{games:100,wins:51,presence:.1},
    seven:{games:200,wins:96,presence:.08},previous:{games:80,wins:36,presence:.08}}}
};
test('changing position reorders live picks, patch list and bots without changing measured rank rates', () => {
  for (const matchType of ['ranked','bots']) for (const [role,id] of [['5',5],['4',26]]) {
    const state = {role,heroPool:[5,26],stats:{meta:scoped},matchType};
    const winner = recommend(state,heroes)[0];
    assert.equal(winner.heroId,id);
    assert.equal(recommendMeta(state,heroes)[0].heroId,id);
    assert.equal(winner.evidence.hero.rate,50);
    assert.equal(winner.evidence.signals.position.role,role);
    assert.equal(buildPrompt(state,heroes,{asData:true}).candidateEvidence[0].id,id);
    assert.match(buildBrief(state,heroes),/STRATZ all ranks/);
    assert.doesNotMatch(buildBrief({...state,patch:'7.40'},heroes),/STRATZ|DotaTrack/);
  }
  // With STRATZ connected, the same rates carry the player's rank bracket as their source.
  const ranked = {...scoped,position:{...scoped.position,label:'Legend–Ancient'}};
  const rankedState = {role:'5',heroPool:[5,26],stats:{meta:ranked},matchType:'ranked'};
  assert.equal(recommend(rankedState,heroes)[0].evidence.signals.position.source,'Legend–Ancient');
  assert.match(buildBrief(rankedState,heroes),/Pos WR = STRATZ Legend–Ancient\./);
  assert.doesNotMatch(buildBrief(rankedState,heroes),/STRATZ all ranks/);
  assert.equal(recommend({role:'5',heroPool:[5,26],stats:{meta:scoped},matchType:'ranked'},heroes)[0].evidence.signals.position.source,null);
  const s = signals(scoped,5,'5',.5);
  assert.equal(s.pickChange,2);
  assert.equal(s.seven.rate,48);
  assert.equal(s.high.rate,53);
  assert.equal(signals(scoped,26,'any',.5),null);
  assert.equal(signals({position:{rows:{26:{5:{games:50,rate:85}}}}},26,'5',.5),null);
});
test('optional feeds accept numeric records only, reject stale and mismatched snapshots and fall back independently', async t => {
  const data = {version:1,source:'stratz',periodLabel:'Patch 7.42a',updatedAt:new Date().toISOString(),heroes:{},pos:{}};
  for (const h of heroes) {
    data.heroes[h.id] = {id:h.id}; data.pos[h.id] = {1:[350,50.5],2:[20,999],3:['invalid',12]};
  }
  const raw = 'window.DBCP_STRATZ = '+JSON.stringify(data)+';';
  const position = parsePositions(raw,heroes,patch);
  assert.deepEqual(position.rows[5],{1:{games:350,rate:50.5}});
  assert.throws(()=>parsePositions(raw+'alert(1)',heroes,patch));
  assert.throws(()=>parsePositions(raw,heroes,{name:'7.43'}));
  assert.throws(()=>parsePositions(raw,heroes,patch,Date.now()+72*3600000));
  const text = 'strength:{population:"immortal"},windowDays:17.5,'+heroes.map(h =>
    '{slug:"hero",name:"'+h.localized_name+'",attr:"str",all:{wr:51},at:{"3":{wr:48.2,n:345,tier:"B"},"4":{wr:55,n:432,tier:"A"}}}').join(',');
  assert.deepEqual(parseHigh(text,heroes,patch).rows[5][4],{rate:55,games:432});
  assert.throws(()=>parseHigh(text.replace('immortal','other'),heroes,patch));
  t.mock.method(global,'fetch',async()=>Response.json({},{status:503}));
  const cached = await fetchFeeds(heroes,patch,{position});
  assert.ok(cached.position.failed && cached.position.count);
  assert.equal(cached.high.rows,undefined);
  assert.equal((await fetchFeeds(heroes,{name:'7.43'},{position})).position.rows,undefined);
});
