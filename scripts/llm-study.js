import {readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs';
import {baseCatalog} from '../src/catalog.js';
import {sample} from '../src/scenarios.js';
import {prepare,cleanBoard,isLegal} from '../src/domain.js';
import {discussion,discuss,makeCouncilClient,selectFinal,maxRegret} from '../src/council.js';
import {arbitrate} from '../src/arbitration.js';
import assert from 'node:assert/strict';
const meta=JSON.parse(readFileSync('data/meta.json'));
const replay=process.argv.includes('--replay');
if(replay&&process.argv.includes('--live'))throw Error('Choose --live or --replay');
const archive=replay?JSON.parse(readFileSync('data/llm-benchmark.json')):null;
const dir=replay?'results/llm-replay':'results/llm';
mkdirSync(dir,{recursive:true});
const cases=[
 ['five',0,41],['shared',0,26],['solo',0,13],['mid',0,13],['hero',0,86],['blocked',0,48],
 ['five',0,8],['shared',0,86],['solo',0,49],['mid',0,129],['hero',0,26],['blocked',0,41],
 ['five'],['shared'],['triangle'],['duo'],['strict'],['floor'],
 ['five',0,'push',[1,7]],['five',4,'save',[1,7]],
 ['functions',1,'initiate',[44,74]],['blocked',0,'control',[44,74]],
 ['locked',3,'initiate',[18,99]],['hero',0,'save',[18,99]]
];
const matches=(c,t)=>typeof t==='string'?baseCatalog.find(h=>h.id===c.hero).tags.includes(t):c.hero===t;
const input=cases.map(([scenario,i,target,enemies],n)=>{
  const source=sample(scenario);
  if(enemies)source.enemies=enemies;
  const board=cleanBoard(source,baseCatalog);
  const player=board.players[i]?.id;
  if(typeof target==='string')board.players[i].wish={
    push:'Хочу быстро сносить вражеские строения.',
    save:'Хочу спасать союзников, которых поймали в драке.',
    initiate:'Хочу сам начинать командные драки.',
    control:'Хочу надолго выключать врага из драки.'
  }[target];
  else if(target)board.players[i].wish='Если возможно, хочу сыграть на '+baseCatalog.find(h=>h.id===target).name+'. Это приоритет для меня.';
  const ctx=prepare(board,baseCatalog,meta);
  const id=String(n+1).padStart(2,'0');
  if(target)assert(ctx.lists[player].some(c=>matches(c,target)));
  return {id,scenario,target,player,ctx};
});
const file=x=>dir+'/'+x.id+'.json';
async function measure(x){
  const {ctx,id,player,target,scenario}=x;
  const calls=[];
  const request=async(url,opt)=>{
    const start=performance.now(),question=JSON.parse(opt.body);
    const record={question:question.messages,route:question.model};
    calls.push(record);
    try{
      const response=await fetch(url,opt);
      const data=await response.clone().json().catch(()=>({}));
      Object.assign(record,{status:response.status,model:data.model,usage:data.usage,finish:data.choices?.[0]?.finish_reason,content:data.choices?.[0]?.message?.content});
      return response;
    }catch(e){record.error=e.name;throw e;}finally{record.ms=performance.now()-start;}
  };
  const time=new Date().toISOString();
  const [result,reference]=await discuss(ctx,makeCouncilClient({},request),discussion());
  writeFileSync(file(x),JSON.stringify({time,id,scenario,player,target,board:ctx.board,calls,result,reference},null,2));
  console.log(id,scenario,result.metrics.responses+'/'+result.metrics.requests,Math.round(result.metrics.elapsedMs/1000)+'s',calls.map(c=>c.status||c.error).join(','));
  if(calls.some(c=>c.status===429))await new Promise(r=>setTimeout(r,60000));
}
if(process.argv.includes('--live')){
  const queue=input.filter(x=>!existsSync(file(x))&&(!process.argv.includes('--roles')||Number(x.id)>18));
  await Promise.all(Array.from({length:process.argv.includes('--roles')?1:2},async()=>{while(queue.length)await measure(queue.shift());}));
}


const variants=r=>r.plan?[r.plan,...r.alternatives]:[];
const key=p=>p?.picks.map(c=>c.key).join('|')??'';
const sequence=r=>variants(r).map(key).join('/');
const read=path=>JSON.parse(readFileSync(path));
const write=(name,rows)=>{
  const fields=Object.keys(rows[0]);
  const encode=v=>/[",\n\r]/.test(String(v))?'"'+String(v).replaceAll('"','""')+'"':String(v??'');
  writeFileSync(dir+'/'+name+'.csv',[fields.join(','),...rows.map(row=>fields.map(k=>encode(row[k])).join(','))].join('\n')+'\n');
};
const mean=a=>a.reduce((s,x)=>s+x,0)/a.length;
const votesAt=(x,events,initial=false)=>{
  const votes=new Map();
  for(const e of events){
    if(!e.from.startsWith('seat')||['error','rules'].includes(e.model)||(initial&&e.round>2))continue;
    const player=x.ctx.board.players[Number(e.from.slice(4))-1];
    votes.set(player.id,e.picks.map(label=>x.ctx.lists[player.id].find(c=>
      x.ctx.heroes[c.hero].name+' ('+c.role+')'===label).key));
  }
  return votes;
};
function negotiate(x,votes,method='fair',limit=3){
  const bonus=picks=>mean(picks.map(c=>[.06,.035,.015][votes.get(c.player)?.indexOf(c.key)]??0));
  return arbitrate(x.ctx,method,{bonus,limit});
}
function correct(x,plan){
  return x.target&&plan?Number(matches(plan.picks.find(p=>p.player===x.player),x.target)):null;
}
function audit(x,r,type,holdout){
  const plans=variants(r);
  for(const p of plans){
    assert(isLegal(p.picks,x.ctx));
    assert(!p.picks.some(c=>x.ctx.board.enemies.includes(c.hero)||x.ctx.board.bans.includes(c.hero)));
    assert.equal(new Set(plans.map(key)).size,plans.length);
  }
  const p=r.plan;
  const pairs=p?.picks.flatMap(c=>x.ctx.board.enemies.map(enemy=>holdout[enemy].find(v=>v.hero_id===c.hero)))??[];
  assert(pairs.every(v=>v&&v.games_played>0));
  const H=p?mean(pairs.map(v=>(v.games_played-v.wins+25)/(v.games_played+50))):null;
  return {id:x.id,scenario:x.scenario,type,target:x.target,player:x.player,
    top:key(p),all:sequence(r),count:plans.length,hit:correct(x,p),
    hit3:x.target?Number(plans.some(v=>correct(x,v))):null,
    Q:p?.score.Q,F:p?p.score.Q-.25*p.maxLoss:null,L:p?.maxLoss,min:p?.score.minimum,D:p?.score.D,H,
    raw:p?mean(pairs.map(v=>1-v.wins/v.games_played)):null,
    pairs:pairs.length,nMin:p?Math.min(...pairs.map(v=>v.games_played)):null,
    ms:r.metrics.elapsedMs,msg:r.metrics.messages};
}

// Faults are injected at the final decision boundary, using the same fixed candidate menu.
function stress(x,record,menu){
  const clean=variants(record.result), candidates=variants(menu).slice(0,5);
  const control=clean.map(p=>candidates.findIndex(a=>key(a)===key(p)));
  if(control.includes(-1))return [];
  const worst=candidates.reduce((i,p,j)=>p.objective<candidates[i].objective?j:i,0);
  const damaged={
    clean:control,timeout:null,empty:[],unknown:[999],partial:[control[0]],
    duplicate:[control[0],control[0],control[0]],reverse:[worst,...control.filter(i=>i!==worst)].slice(0,3)
  };
  const expected=Math.min(3,candidates.length);
  const rows=[];
  for(const [fault,ids] of Object.entries(damaged)){
    const valid=Array.isArray(ids)&&ids.length>0&&ids.every(i=>Number.isInteger(i)&&candidates[i]);
    const base=record.reference.plan;
    const {plans:safe}=selectFinal(candidates,ids,base);
    const {plans:guarded,replaced:guard}=selectFinal(candidates,ids,base,true);
    for(const [mode,ps] of Object.entries({direct:valid?ids.map(i=>candidates[i]):[],checked:safe,guarded})){
      const keys=ps.map(key);
      const full=keys.length===expected&&new Set(keys).size===expected;
      rows.push({id:x.id,fault,mode,received:ids?.join('|')??'timeout',expected,
        full:Number(full),same:Number(keys.join('/')===sequence(record.result)),
        bad:Number(!full||base.objective-ps[0].objective>maxRegret),
        changed:Number(mode==='guarded'&&guard),hit:correct(x,ps[0]),output:keys.join('/')});
    }
  }
  return rows;
}
if(replay||process.argv.includes('--report')){
  const holdout=archive?.holdout??Object.assign({},...['holdout','holdout-roles'].map(n=>read(dir+'/'+n+'.json').rows));
  const scores=[],failures=[],api=[],details=[];
  for(const x of input){
    if(!replay&&!existsSync(file(x))){console.log('pending',x.id);continue;}
    const r=replay?structuredClone(archive.runs[x.id]):read(file(x));
    if(!replay)assert.deepEqual(r.board,x.ctx.board);
    const votes=votesAt(x,r.result.trace);
    const initial=votesAt(x,r.result.trace,true);
    const benchmark=arbitrate(x.ctx,'fair');
    if(replay){
      const recorded=negotiate(x,votes,'fair',8);
      const menu=[...variants(recorded),...variants(benchmark)];
      const plans=r.order.map(k=>{
        const plan=menu.find(p=>key(p)===k);
        assert(plan,'Unknown saved plan '+k);
        return {...plan,strategy:r.explained};
      });
      r.result.plan=plans[0]??null;
      r.result.alternatives=plans.slice(1);
      r.reference={...benchmark,metrics:{...benchmark.metrics,elapsedMs:r.baselineMs}};
    }
    assert.equal(sequence(benchmark),sequence(r.reference));
    const structured=arbitrate(x.ctx,'fair',{bonus:picks=>.06*(correct(x,{picks})||0)/picks.length});
    const methods={Q:arbitrate(x.ctx,'quality'),F:r.reference,form:structured,
      first:negotiate(x,initial),before:negotiate(x,votes,'quality'),after:negotiate(x,votes),LLM:r.result};
    for(const [k,v] of Object.entries(methods))scores.push(audit(x,v,k,holdout));
    if(r.reference.plan){
      const menu=negotiate(x,votes,'fair',8);
      const cases=stress(x,r,menu);
      assert(cases.length,'captain menu mismatch '+x.id);
      failures.push(...cases);
      details.push({id:x.id,menu:variants(menu).slice(0,5).map(p=>({picks:key(p),F:p.objective})),
        trace:r.result.trace,stress:cases});
    }
    const m=r.result.metrics;
    api.push({id:x.id,scenario:x.scenario,requests:r.calls.length,responses:m.responses,
      errors:m.errors,tokens:r.calls.reduce((s,c)=>s+(c.usage?.total_tokens??0),0),
      models:[...new Set(r.calls.map(c=>c.model??'unknown'))].join('|'),
      elapsed:m.elapsedMs,review:r.result.trace.filter(e=>e.round===3&&e.model!=='error').length,
      captain:Number(!!r.result.plan?.strategy),conflicts:r.reference.metrics.conflicts});
  }
  write('scores',scores);write('faults',failures);write('calls',api);
  writeFileSync(dir+'/traces.jsonl',details.map(x=>JSON.stringify(x)).join('\n')+'\n');
  console.table(api);
}
