import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {once} from 'node:events';
import {sample} from '../src/scenarios.js';
import {cleanBoard,prepare,isLegal} from '../src/domain.js';
import {baseCatalog} from '../src/catalog.js';
import {discuss,makeCouncilClient,discussion,selectFinal} from '../src/council.js';
import {createApp} from '../src/server.js';

const meta=JSON.parse(readFileSync(new URL('../data/meta.json',import.meta.url)));
const context=id=>prepare(cleanBoard(sample(id),baseCatalog),baseCatalog,meta);

test('free API uses anonymous requests, no profile names or account links; validated captain can reorder',async()=>{
  const ctx=context('five');
  ctx.board.players[0].name='PrivateName';
  ctx.board.players[0].profile={accountId:123456789};
  ctx.board.players[0].wish='Хочу Void';
  let order;
  const client=makeCouncilClient({},async(url,opt)=>{
    assert(!opt.headers.Authorization);
    assert(!/PrivateName|123456789/.test(opt.body));
    const input=JSON.parse(opt.body);
    assert.equal(input.model,'kilo-auto/free');
    const data=JSON.parse(input.messages[1].content);
    const out={message:'Ответ'};
    if(data.options)out.keys=[data.options.at(-1).id];
    if(data.choices){
      assert.equal(data.proposals[0].wish,'Хочу Void');
      order=data.choices[1].team;
      out.plans=[{id:1,strategy:'Давить',risk:'Мало контроля'}];
    }
    return Response.json({choices:[{message:{content:JSON.stringify(out)}}],model:'mock'});
  });
  const [r]=await discuss(ctx,client,discussion('Командные драки'));
  assert.equal(r.metrics.errors,0);
  assert.deepEqual(r.plan.picks.map(x=>[ctx.heroes[x.hero].name,x.role]),order);
  assert.equal(r.plan.strategy,'Давить');
  assert.equal(r.alternatives.length,2);
  assert([r.plan,...r.alternatives].every(x=>isLegal(x.picks,ctx)));
  assert.throws(()=>makeCouncilClient({COUNCIL_MODEL:'paid'}));
});

test('outage, malformed JSON, unknown candidate and invalid captain IDs preserve baseline',async()=>{
  for(const client of [makeCouncilClient({},async()=>new Response('',{status:429})),
    makeCouncilClient({},async()=>Response.json({choices:[{message:{content:'oops'}}]})),
    async()=>({model:'fake',tokens:0,obj:{message:'Bad',keys:['999:7'],plans:[{id:999}]}})]){
    const [r,ref]=await discuss(context('shared'),client,discussion());
    assert.deepEqual(r.plan,ref.plan);
    assert(r.metrics.errors);
  }
  const [none]=await discuss(context('strict'),()=>assert.fail(),discussion());
  assert.equal(none.metrics.requests,0);
});

test('owner can intervene and cancel, interrupted runs are not saved',async t=>{
  let started;
  const ready=new Promise(resolve=>started=resolve);
  const app=createApp({dbFile:':memory:',councilClient:async(_,data,signal)=>{
    started();
    await new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
  }});
  app.listen(0,'127.0.0.1');await once(app,'listening');t.after(()=>app.close());
  const post=async(path,body,token)=>fetch('http://127.0.0.1:'+app.address().port+'/api/rooms'+path,{
    method:body?'POST':'GET',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(body)});
  const room=await (await post('',{scenario:'shared'})).json();
  const send=(path,body,token=room.token)=>post('/'+room.id+path,body,token);
  const invite=await (await send('/invite',{revision:0,player:'p1'})).json();
  const opts={method:'council',revision:0};
  assert.equal((await send('/runs',opts,invite.token)).status,403);
  const pending=send('/runs',opts);
  await ready;
  assert.equal((await send('/council',{revision:0,note:'Пуш'})).status,200);
  assert.equal((await (await send('/council')).json()).events[0].message,'Пуш');
  await send('/council',{cancel:true});
  assert.equal((await pending).status,409);
  assert.equal((await (await send('')).json()).summaries.length,0);
});

test('captain guard restores the top formula pick only outside the permitted loss',()=>{
  const plan=(key,objective)=>({picks:[{key}],objective});
  const base=plan('A',.6),b=plan('B',.59),c=plan('C',.55),d=plan('D',.54);
  const menu=[b,c,d];
  for(const ids of [null,[],[99],[0,0],[0]]){
    assert.deepEqual(selectFinal(menu,ids,base,true),{plans:menu,replaced:false});
  }
  assert.deepEqual(selectFinal(menu,[1],base,false).plans,[c,b,d]);
  assert.deepEqual(selectFinal(menu,[1],base,true),{plans:[base,c,b],replaced:true});
  assert.deepEqual(selectFinal([c,base,b],[0,1,2],base,true).plans,[base,c,b]);
});
