import { parseArgs } from 'node:util';
import { readFileSync,writeFileSync } from 'node:fs';
import { baseCatalog } from '../src/catalog.js';
import { cleanBoard,prepare } from '../src/domain.js';
import { modes,run } from '../src/agents.js';
import { scenarios } from '../src/scenarios.js';

const {values}=parseArgs({options:{loops:{type:'string',default:'10'},suite:{type:'string',default:'lab2'},
  out:{type:'string',default:'experiment.csv'}}});
const loops=Number(values.loops);
if (!Number.isInteger(loops) || loops<1 || loops>1000) throw new Error('--loops: 1…1000');
if (!['lab2','lab3','lab4'].includes(values.suite)) throw new Error('--suite: lab2, lab3 или lab4');
const meta=JSON.parse(readFileSync(new URL('../data/meta.json',import.meta.url)));
const variants={
  lab2:modes.map(method=>({method,fault:'none',recover:false})),
  lab3:['bids','negotiation'].map(method=>({method,fault:'none',recover:false})),
  lab4:['none','silence','stale','invalid'].flatMap(fault=>[false,true].map(recover=>({method:'negotiation',fault,recover}))),
}[values.suite];
const selected=values.suite==='lab3' ? scenarios.filter(s=>['five','mid','hero','strict','condition','floor'].includes(s.id)) : scenarios;
const rows=[];
for (const scenario of selected) {
  const ctx=prepare(cleanBoard(scenario.board,baseCatalog),baseCatalog,meta);
  const exact=await run(ctx,'exact');
  for (const v of variants) await run(ctx,v.method,v);
  for (let i=0;i<loops;i++) {
    const offset=i%variants.length;
    for (const v of [...variants.slice(offset),...variants.slice(0,offset)]) {
      const r=await run(ctx,v.method,v);
      const s=r.plan?.score;
      rows.push({scenario:scenario.id,trial:i+1,...v,status:r.status,Q:s?.Q??null,
        gap:exact.plan&&s ? Math.max(0,exact.plan.score.Q-s.Q) : null,
        mean:s?.mean??null,minimum:s?.minimum??null,
        maxConcession:r.concessions.length ? Math.max(...r.concessions.map(x=>x.loss)) : null,
        roleChanges:r.concessions.filter(c=>c.changed).length,...r.metrics});
    }
  }
}
const header=Object.keys(rows[0]);
writeFileSync(values.out,[header.join(','),...rows.map(row=>header.map(k=>row[k]??'').join(','))].join('\n')+'\n');
console.log(rows.length+' прогонов → '+values.out);
