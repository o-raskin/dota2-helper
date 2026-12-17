'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { feedRoster, publicRoster, completedRoster, createOpponentArchive } = require('../electron/opponent-collector.cjs');
const { fetchOpponentHistory } = require('../electron/draft-stats.cjs');
const { buildPrompt, buildBrief } = require('../core/engine.cjs');
const heroes = require('../data/heroes.json');
const context = { side:'radiant', matchId:'42', own:'1000', enemies:[2,5], myHero:29 };
const game = { ...context, heroId:29, won:true };
const details = { match_id:42, start_time:30000, radiant_win:true, players:[
  {hero_id:29,player_slot:1,account_id:1000},
  {hero_id:2,player_slot:128,account_id:3210123,personaname:'external'},
  {hero_id:5,player_slot:129,account_id:4294967295},
  {hero_id:26,player_slot:130,account_id:3210123},
  {hero_id:8,player_slot:131,account_id:0},
  {hero_id:7,player_slot:132,account_id:null}
]};
test('live feed requires the correct team and ignores own ID, unavailable IDs, duplicates and unrevealed heroes', () => {
  const feed = { player:{team_name:'radiant',team3:{player5:{accountid:5555},player6:{accountid:5555},
    player7:{accountid:1000},player8:{accountid:2222},player9:{accountid:4294967295}}},
    hero:{team3:{player5:{id:2},player8:{id:99}}} };
  assert.deepEqual(feedRoster(feed,context).filter(Boolean),[{accountId:'5555',assignedHeroId:2}]);
  assert.deepEqual(feedRoster(feed,{...context,side:'unknown'}),[]);
  const games = [{match_id:'42',players:[{team_slot:2,team:0,account_id:1000,hero_id:29},
    {team_slot:5,team:1,account_id:3210123,hero_id:5},{team_slot:4,team:1,account_id:9383,hero_id:99}]}];
  assert.equal(publicRoster(games,context)[4].accountId,'3210123');
  assert.equal(publicRoster(games,context).filter(Boolean).length,1);
  for (const patch of [{side:'dire'},{matchId:'43'},{myHero:6},{own:'1'}])
    assert.deepEqual(publicRoster(games,{...context,...patch}),[]);
});
test('archive verifies opponent side, deduplicates simultaneous requests and retains just the right game on restart',async t=>{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'draft-foes-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file = path.join(dir,'cache.json');
  let calls=0;
  const archive = createOpponentArchive({file,match:async()=>details,wait:async()=>{},
    history:async(id,cutoff)=>{
      calls++;
      assert.equal(cutoff,30000);
      assert.equal(id,'3210123');
      return {last20:{matches:0,heroes:[]},last50:{matches:0,heroes:[]}};
    }});
  const [a,b]=await Promise.all([archive.collect(game,'1000'),archive.collect(game,'1000')]);
  assert.equal(calls,1);
  assert.deepEqual(a,b);
  assert.deepEqual(a.rows.map(r=>r.status),['empty','unavailable','unavailable','unavailable','unavailable']);
  assert.doesNotMatch(fs.readFileSync(file,'utf8'),/external/);
  const copy = createOpponentArchive({file});
  assert.deepEqual(copy.get(game),a);
  assert.equal(copy.get({...game,heroId:7}),null);
  assert.equal(completedRoster({...game,won:false},details,'1000'),null);
  assert.equal(completedRoster({...game,side:'dire'},details,'1000'),null);
  assert.equal(completedRoster(game,details,'1050'),null);
});
test('pre-match history excludes the current match, future games and matches still running at the cutoff',async t=>{
  const data = [10000,12000,29000,30000,40000].map((start_time,i) => ({start_time,duration:1800,
    hero_id:i<2?2:5,match_id:i+1,player_slot:0,radiant_win:true,game_mode:22,lobby_type:7}));
  t.mock.method(global,'fetch',async()=>Response.json(data));
  const row=await fetchOpponentHistory('3210123',30000);
  assert.equal(row.newest,12000);
  assert.deepEqual(row.last50,{matches:2,heroes:[{heroId:2,games:2,wins:2}]});
});
test('both briefs for picks and game plans include anonymous windows and actual on-pick experience even outside the top picks',()=>{
  const window = matches => ({matches,heroes:[{heroId:29,games:12,wins:8},{heroId:6,games:3,wins:2},
    {heroId:8,games:2,wins:1},{heroId:26,games:2,wins:1},{heroId:2,games:1,wins:1}]});
  const opponent={ accountId:'3210123', name:'external', confirmedHeroId:2,last20:window(20),last50:window(50) };
  for(const myHero of [null,5]){
    const board={role:'5',heroPool:[5,26],myHero,allies:myHero?[5]:[],enemies:[2],opponents:[opponent]};
    const full=buildPrompt(board,heroes,{asData:true});
    assert.deepEqual(full.opponentHistory[0].last50.onPick,{games:1,wins:1});
    const brief=buildBrief(board,heroes);
    assert.match(brief,/20\(20\).*locked 1\/1.*50\(50\).*locked 1\/1/);
    assert.doesNotMatch(brief+JSON.stringify(full),/external|3210123/);
    assert.doesNotMatch(buildBrief({...board,matchType:'bots'},heroes),/Public ranked history/);
  }
});
