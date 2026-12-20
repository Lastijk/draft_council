import assert from 'node:assert/strict';
import { mkdtemp,rm,writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { test } from 'node:test';
import { createApp } from '../src/server.js';

test('room permissions, live import boundary, revision checks and durable replay',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'draft-http-'));
  const dbFile=join(directory,'rooms.sqlite');
  const positionMetaFile=join(directory,'position-meta.json');
  await writeFile(positionMetaFile,JSON.stringify({source:'Fixture',patch:'test',asOf:'2026-11-29T00:00:00Z',
    byRank:{all:{2:{13:[1000,570]}}}}));
  let matchupRequests=0;
  const provider={
    profile:async input=>({accountId:123,name:input,status:'available',heroes:{13:{n:40,w:20}},windowDays:180}),
    matchups:async()=>{matchupRequests++;return {byHero:{13:{6:{n:500,w:300}}},warnings:[]};},
  };
  let server;
  const start=async()=>{
    server=createApp({dbFile,provider,guide:null,positionMetaFile});
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    return 'http://127.0.0.1:'+server.address().port+'/api/';
  };
  const stop=async()=>{const closed=once(server,'close');server.close();await closed;server=null;};
  let base=await start();
  async function client(path,method='GET',data,token) {
    const r=await fetch(base+path,{method,body:data===undefined?undefined:JSON.stringify(data),
      headers:{...(token?{Authorization:'Bearer '+token}:{}),'Content-Type':'application/json'}});
    return {status:r.status,body:await r.json()};
  }
  try {
    const created=await client('rooms','POST',{scenario:'mid'});
    assert.equal(created.status,201);
    const room='rooms/'+created.body.id,owner=created.body.token;
    let board=created.body.board;
    const study=await client(room+'/runs','POST',{revision:0,method:'lab4',fault:'offline',live:false},owner);
    assert.equal(study.status,201);
    assert.deepEqual(study.body.results.map(r=>r.method),['control','exposed','protected']);
    assert.equal(study.body.results[1].plan,null);
    assert.deepEqual(study.body.results[2].plan,study.body.results[0].plan);
    assert.equal((await client(room+'/runs','POST',{revision:0,method:'lab4',fault:'unknown'},owner)).status,400);
    assert.equal(matchupRequests,0);
    assert.equal((await client(room)).status,401);
    const invite=await client(room+'/invite','POST',{revision:0,player:'p1'},owner);
    assert.equal(invite.status,200);
    const member=invite.body.token;
    assert.equal((await client(room,'GET',undefined,member)).body.access,'p1');
    assert.equal((await client(room+'/player','PUT',{revision:0,player:board.players[1]},member)).status,403);
    assert.equal((await client(room+'/board','PUT',{revision:0,board},member)).status,403);
    const imported=await client(room+'/profile','POST',{revision:0,player:'p1',input:'123'},member);
    assert.equal(imported.status,200);
    assert.equal(imported.body.board.players[0].profile.heroes[13].n,40);
    const preview=await client(room+'/pool/p1','GET',undefined,member);
    assert.equal(preview.status,200);
    assert.deepEqual(Object.keys(preview.body.roles),['1','2','3','4','5']);
    assert(Object.values(preview.body.roles).every(rows=>rows.length===3));
    const r=await client(room+'/runs','POST',{revision:1,method:'compare'},owner);
    assert.equal(r.status,201);
    assert.equal(r.body.results.length,3);
    assert.equal(r.body.results[0].status,'ready');
    assert.equal(matchupRequests,1);
    assert.equal(r.body.data.inputs.scoringVersion,3);
    assert.equal(r.body.data.positionSource.source,'Fixture');
    assert.deepEqual(r.body.data.inputs.positionStats[2][13],[1000,570]);
    board={...imported.body.board,enemies:[6,129]};
    const changed=await client(room+'/board','PUT',{revision:1,board},owner);
    assert.equal(changed.status,200);
    assert.equal((await client(room+'/confirm','POST',{revision:2,player:'p1',method:'exact',run:r.body.id},member)).status,409);
    assert.equal((await client(room+'/board','PUT',{revision:1,board},owner)).status,409);
    const newer=await client(room+'/runs','POST',{revision:2,method:'negotiation'},owner);
    assert.equal(newer.status,201);
    assert(!newer.body.results[0].plan.picks.some(x=>x.hero===129));
    const alternative=newer.body.results[0].alternatives[0];
    assert(alternative);
    assert.equal((await client(room+'/confirm','POST',{revision:2,player:'p1',method:'negotiation',run:newer.body.id},owner)).status,403);
    const confirm=await client(room+'/confirm','POST',{revision:2,player:'p1',method:'negotiation',option:1,run:newer.body.id},member);
    assert.equal(confirm.status,200);
    const chosen=alternative.picks.find(p=>p.player==='p1');
    assert.deepEqual(confirm.body.board.players[0].locked,{hero:chosen.hero,role:chosen.role});
    await stop();
    base=await start();
    assert.deepEqual((await client(room+'/runs/'+study.body.id,'GET',undefined,owner)).body.results,study.body.results);
    const replay=await client(room+'/runs/'+r.body.id,'GET',undefined,owner);
    assert.equal(replay.status,200);
    assert.deepEqual(replay.body.results,r.body.results);
    assert.equal((await client(room,'GET',undefined,owner)).body.revision,3);
  } finally {
    if(server)await stop();
    await rm(directory,{recursive:true,force:true});
  }
});
