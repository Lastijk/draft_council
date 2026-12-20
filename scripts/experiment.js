import { parseArgs } from 'node:util';
import { readFileSync,writeFileSync } from 'node:fs';
import { baseCatalog } from '../src/catalog.js';
import { cleanBoard,prepare } from '../src/domain.js';
import { modes,run } from '../src/agents.js';
import { arbitrate, comparisons, trials } from '../src/arbitration.js';
import { scenarios, lab2Scenarios } from '../src/scenarios.js';

const {values}=parseArgs({options:{loops:{type:'string',default:'10'},suite:{type:'string',default:'lab2'},
  traces:{type:'string'},out:{type:'string',default:'experiment.csv'}}});
const loops=Number(values.loops);
if (!Number.isInteger(loops) || loops<1 || loops>1000) throw new Error('--loops: 1…1000');
if (!['lab2','lab3','lab4'].includes(values.suite)) throw new Error('--suite: lab2, lab3 или lab4');
const meta=JSON.parse(readFileSync(new URL('../data/meta.json',import.meta.url)));
const rows=[], traces=[];
const suite=values.suite;
const signature=r=>r.plan?[r.plan,...r.alternatives].map(p=>p.picks.map(x=>x.key).join('|')).join('/'):'';
for (const scenario of suite==='lab2'?lab2Scenarios:scenarios) {
  const ctx=prepare(cleanBoard(scenario.board,baseCatalog),baseCatalog,meta);
  const variants=suite==='lab2'?modes.map(method=>({method,fault:'none',recover:false})):
    suite==='lab3'?comparisons.lab3.map(method=>({method,fault:'none'})):
    ctx.board.players.flatMap(({id:faultPlayer})=>trials.flatMap(fault=>
      comparisons.lab4.map(method=>({method,fault,faultPlayer}))));
  const execute=v=>suite==='lab2'?run(ctx,v.method,v):arbitrate(ctx,v.method,v);
  const reference=suite==='lab2'?await run(ctx,'exact'):arbitrate(ctx,suite==='lab3'?'quality':'control');
  for (const v of variants) await execute(v);
  for (let i=0;i<loops;i++) {
    const offset=i%variants.length;
    for (const v of [...variants.slice(offset),...variants.slice(0,offset)]) {
      const r=await execute(v);
      const s=r.plan?.score;
      const snapshot=suite==='lab2'?{}:{
        referenceReady:!!reference.plan, applicable:!v.faultPlayer||ctx.lists[v.faultPlayer].length>(v.fault==='withhold'?1:0),
        sameOutput:signature(r)===signature(reference),output:signature(r),
      };
      if (!i && values.traces) traces.push(JSON.stringify({scenario:scenario.id,...v,...snapshot,trace:r.trace}));
      rows.push({scenario:scenario.id,trial:i+1,...v,status:r.status,Q:s?.Q??null,
        gap:reference.plan&&s ? Math.max(0,reference.plan.score.Q-s.Q) : null,
        mean:s?.mean??null,minimum:s?.minimum??null,
        maxConcession:r.concessions.length ? Math.max(...r.concessions.map(x=>x.loss)) : null,
        roleChanges:r.concessions.filter(c=>c.changed).length,...snapshot,...r.metrics});
    }
  }
}
if (values.traces) writeFileSync(values.traces,traces.join('\n')+'\n');
const header=Object.keys(rows[0]);
writeFileSync(values.out,[header.join(','),...rows.map(row=>header.map(k=>row[k]??'').join(','))].join('\n')+'\n');
console.log(rows.length+' прогонов → '+values.out);
