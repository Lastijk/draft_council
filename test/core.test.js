import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { baseCatalog } from '../src/catalog.js';
import { scenarios,sample } from '../src/scenarios.js';
import { cleanBoard,prepare,isLegal } from '../src/domain.js';
import { makeGuide,maxRounds,modes,run } from '../src/agents.js';
import { accountId,opendota } from '../src/opendota.js';

const meta=JSON.parse(readFileSync(new URL('../data/meta.json',import.meta.url)));

test('methods use the same valid candidate sets and never exceed the exhaustive optimum',async()=>{
  for (const scenario of scenarios) {
    const ctx=prepare(cleanBoard(scenario.board,baseCatalog),baseCatalog,meta);
    const runs=[];
    for(const mode of modes) runs.push(await run(ctx,mode));
    for(const result of runs) if (result.plan) {
      assert(isLegal(result.plan.picks,ctx),scenario.id+'/'+result.method);
      assert(result.plan.score.Q<=runs[0].plan.score.Q+1e-12);
      assert(result.metrics.rounds<=maxRounds+1);
      assert.equal(result.trace.filter(x=>x.to!==null).length,result.metrics.messages);
      const plans=[result.plan,...result.alternatives];
      assert.equal(plans.length,result.metrics.variants);
      assert.equal(new Set(plans.map(p=>JSON.stringify(p.picks.map(x=>[x.player,x.hero,x.role])))).size,plans.length);
      for (const [option,plan] of plans.entries()) {
        assert(isLegal(plan.picks,ctx));
        if (result.method!=='exact') assert.equal(result.trace.filter(e=>e.type==='accept'&&e.option===option).length,plan.picks.length);
        if (option>0) assert(plan.score.Q<=plans[option-1].score.Q);
      }
    }
  }
});

test('all methods return three distinct plans when available, including different assignments of the same heroes',async()=>{
  const team=prepare(cleanBoard(sample('five'),baseCatalog),baseCatalog,meta);
  const solo=prepare(cleanBoard(sample('solo'),baseCatalog),baseCatalog,meta);
  const heroSet=cleanBoard({players:[1,2,3].map(id=>({id:'p'+id,preferred:1,roles:[1,2,3],pool:[53]})),
    allies:[],enemies:[],bans:[],strictRoles:true},baseCatalog);
  for(const [i,p] of heroSet.players.entries()) p.pool=[[53],[14],[15]][i];
  const reassigned=prepare(heroSet,baseCatalog,meta);
  for (const mode of modes) {
    assert.equal((await run(team,mode)).metrics.variants,3);
    assert.equal((await run(solo,mode)).metrics.variants,2);
    const result=await run(reassigned,mode);
    assert.equal(result.metrics.variants,3);
    assert.equal(new Set([result.plan,...result.alternatives].map(p=>p.picks.map(x=>x.role).join(','))).size,3);
  }
});
test('ranked meta and matchups can change the best pick beyond a linked player’s favorites',async()=>{
  const heroes=[13,17,35,6].map(id=>baseCatalog.find(hero=>hero.id===id));
  const source={
    byRank:{all:{13:[2000,1000],17:[2000,1000],35:[2000,1000]},4:{13:[1000,470],17:[1000,590]}},
  };
  const player={id:'p1',name:'Мид',preferred:2,roles:[2],pool:[13],comfort:{13:.5}};
  const board=cleanBoard({players:[player],allies:[],enemies:[6],bans:[],rank:'auto',strictRoles:true},heroes);
  board.players[0].profile={status:'available',rank:43,heroes:{13:{n:10,w:5}}};
  const ranked=prepare(board,heroes,source);
  assert.equal(ranked.rank,'4');
  const result=await run(ranked,'exact');
  assert.equal(result.plan.picks[0].hero,17);
  assert.equal(result.alternatives.length,2);
  assert.equal(new Set([result.plan,...result.alternatives].map(p=>p.picks[0].hero)).size,3);

  const even=prepare({...board,rank:'all'},heroes,source);
  assert.equal((await run(even,'exact')).plan.picks[0].hero,13);
  const counter=prepare({...board,rank:'all'},heroes,source,{17:{6:{n:500,w:410}}});
  assert.equal((await run(counter,'exact')).plan.picks[0].hero,17);
  const limited=prepare({...board,players:[{...board.players[0],poolOnly:true}]},heroes,source);
  assert.deepEqual(limited.lists.p1.map(c=>c.hero),[13]);
});
test('two strict mid slots are infeasible and a known enemy hero is excluded',async()=>{
  const ctx=prepare(cleanBoard(sample('strict'),baseCatalog),baseCatalog,meta);
  assert.equal((await run(ctx,'exact')).status,'infeasible');
  assert.equal((await run(ctx,'bids')).status,'not_found');
  const before=prepare(cleanBoard(sample('mid'),baseCatalog),baseCatalog,meta);
  assert((await run(before,'exact')).plan.picks.some(x=>x.hero===129));
  const after=prepare(cleanBoard(sample('pivot'),baseCatalog),baseCatalog,meta);
  assert(!(await run(after,'exact')).plan.picks.some(x=>x.hero===129));
});

test('aggregate hero stats do not outrank a practiced carry on a secondary position',async()=>{
  const heroes=baseCatalog.filter(h=>[8,102].includes(h.id));
  const board=cleanBoard({players:[{id:'p1',preferred:1,roles:[1],pool:[]}],allies:[],enemies:[],bans:[],
    rank:'8',strictRoles:true},heroes);
  board.players[0].profile={status:'available',rank:44,heroes:{102:{n:3,w:1}},olderHeroes:{8:{n:130,w:70}}};
  const all={8:[3000,1480],102:[5000,2780]};
  const meta={byRank:{all,4:all,8:{102:[0,0]}}};
  const ctx=prepare(board,heroes,meta);
  assert.equal(ctx.rank,'4');
  assert.equal(ctx.requestedRank,'8');
  assert(ctx.heroMeta[102]>ctx.heroMeta[8]);
  const [carry,flex]=ctx.lists.p1;
  assert.equal(carry.hero,8);
  assert.equal(carry.personal.olderMatches,130);
  assert.equal(carry.personal.evidence,26);
  assert.equal(flex.roleMeta.kind,'secondary');
  assert(flex.metaScore<carry.metaScore);
  for (const mode of modes) assert.equal((await run(ctx,mode)).plan.picks[0].hero,8);

  const measured=prepare(board,heroes,{...meta,positions:{source:'fixture',byRank:{8:{1:{102:[1000,620]}}}}});
  assert.equal(measured.positionSource.rank,'8');
  assert.equal(measured.lists.p1[0].hero,102);
  assert.equal(measured.lists.p1[0].roleMeta.stats.matches,1000);
  assert.equal((await run(measured,'exact')).plan.picks[0].hero,102);
});
test('fault injection rejects stale and invalid envelopes and traces recovery',async()=>{
  const ctx=prepare(cleanBoard(sample('five'),baseCatalog),baseCatalog,meta);
  for (const fault of ['invalid','stale','silence']) {
    const result=await run(ctx,'negotiation',{fault,recover:true,revision:7});
    assert.equal(result.status,'ready');
    assert.equal(result.metrics.fallbacks,1);
    assert.equal(result.metrics.rejected,fault==='silence'?0:1);
    assert(result.trace.some(x=>x.type===(fault==='silence'?'timeout':'bad_bid')));
  }
});
test('negotiation honors conditional concessions in the combined team',async()=>{
  const s=sample('condition');
  const withSave=prepare(cleanBoard(s,baseCatalog),baseCatalog,meta);
  const good=await run(withSave,'negotiation');
  assert(good.trace.some(x=>x.condition?.need==='save'));
  assert.equal(good.status,'ready');
  const noSave=prepare(cleanBoard({...s,allies:[]},baseCatalog),baseCatalog,meta);
  const without=await run(noSave,'negotiation');
  if (without.plan) for (const p of [without.plan,...without.alternatives]) {
    const coversSave=p.picks.some(c=>noSave.heroes[c.hero].tags.includes('save'));
    if (!coversSave) assert.equal(p.picks.find(x=>x.player==='p1').role,2);
  }
});
test('linked profile parser, data normalization, offline and LLM fallback',async()=>{
  assert.equal(accountId('https://www.dotabuff.com/players/123456/matches'),123456);
  assert.equal(accountId('https://www.opendota.com/players/123456'),123456);
  assert.equal(accountId('76561197960389184'),123456);
  assert.throws(()=>accountId('https://www.dotabuff.com.invalid/players/123456'));
  const seen=[];
  const fetcher=async url=>{
    seen.push(url);
    if (!url.pathname.endsWith('/heroes')) return Response.json({profile:{personaname:'Участник'},rank_tier:45});
    return Response.json(url.searchParams.has('date') ? [{hero_id:13,games:42,win:23}] : [
      {hero_id:13,games:100,win:56},{hero_id:8,games:25,win:12},{hero_id:2,games:10,win:15},
    ]);
  };
  const result=await opendota({fetcher}).profile('dotabuff.com/players/123456');
  assert.deepEqual(result.heroes,{13:{n:42,w:23}});
  assert.deepEqual(result.olderHeroes,{8:{n:25,w:12},13:{n:58,w:33}});
  assert(seen.every(u=>u.hostname==='api.opendota.com'));
  const offline=opendota({fetcher:async()=>{throw new Error('offline');}});
  await assert.rejects(offline.profile('123456'),/не отвечает/);
  const guide=makeGuide({LLM_ENDPOINT:'https://llm.invalid',LLM_MODEL:'test',LLM_API_KEY:'fixture'},
    async()=>Response.json({choices:[{message:{content:'{"key":"999999:1","reason":"bad"}'}}]}));
  const ctx=prepare(cleanBoard(sample('five'),baseCatalog),baseCatalog,meta);
  const fallback=await run(ctx,'negotiation',{guide});
  assert.equal(fallback.status,'ready');
  assert(fallback.metrics.llmFailures>0);
});
