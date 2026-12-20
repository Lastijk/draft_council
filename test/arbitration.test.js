import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {baseCatalog} from '../src/catalog.js';
import {sample,scenarios} from '../src/scenarios.js';
import {prepare,cleanBoard,isLegal} from '../src/domain.js';
import {arbitrate,trials} from '../src/arbitration.js';

const meta=JSON.parse(readFileSync(new URL('../data/meta.json',import.meta.url)));
const context=id=>prepare(cleanBoard(sample(id),baseCatalog),baseCatalog,meta);
const options=r=>r.plan?[r.plan,...r.alternatives]:[];

test('arbitration changes who receives Rubick and reduces the worst concession',()=>{
  const ctx=context('shared');
  const before=arbitrate(ctx,'quality'),after=arbitrate(ctx,'fair');
  assert.equal(before.metrics.conflicts,1);
  assert.equal(before.plan.picks[0].hero,86);
  assert.equal(after.plan.picks[1].hero,86);
  assert(after.plan.maxLoss<before.plan.maxLoss);
  assert(after.plan.score.Q<before.plan.score.Q);
  assert.equal(after.metrics.messages,before.metrics.messages);
  assert.equal(options(after).length,3);
  assert.equal(arbitrate(ctx,'exposed',{fault:'withhold'}).metrics.variants,1);
});

test('conditional switches require a save, impossible boards stay unresolved',()=>{
  for(const method of ['quality','fair']){
    const veto=options(arbitrate(context('veto'),method));
    assert(veto.length && veto.every(p=>p.picks[0].role===2));
    assert(options(arbitrate(context('condition'),method)).some(p=>p.picks[0].role===3));
    for(const id of ['strict','floor']) assert.equal(arbitrate(context(id),method).plan,null);
  }
});

test('recovery restores all recommendations without fabricating consent',()=>{
  for(const {id} of scenarios){
    const ctx=context(id),clean=options(arbitrate(ctx,'control'));
    for(const p of clean) assert(isLegal(p.picks,ctx));
    for(const {id:faultPlayer} of ctx.board.players) for(const fault of trials){
      const params={faultPlayer,fault,revision:7};
      const r=arbitrate(ctx,'protected',params);
      assert.deepEqual(options(r),clean);
      if(fault==='offline') assert(!r.trace.some(e=>e.from===faultPlayer && e.to==='coordinator'));
      if(clean.length && !['none','withhold'].includes(fault)){
        assert.equal(arbitrate(ctx,'exposed',params).plan,null);
        assert.equal(r.metrics.fallbacks,1);
      }
    }
  }
});
