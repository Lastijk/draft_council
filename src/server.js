import {discussion,discuss,makeCouncilClient} from './council.js';
import {arbitrate,comparisons,trials} from './arbitration.js';
import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { baseCatalog, positions, functions } from './catalog.js';
import { cleanBoard, InputError, prepare, isLegal, scoringVersion } from './domain.js';
import { opendota } from './opendota.js';
import { loadPositionMeta } from './position-meta.js';
import { run, makeGuide, modes, faults } from './agents.js';
import { sample, scenarios } from './scenarios.js';

const hash=value=>createHash('sha256').update(value).digest('hex');
const token=()=>randomBytes(24).toString('base64url');
const createId=()=>randomBytes(9).toString('hex');
const sourceMeta=JSON.parse(readFileSync(new URL('../data/meta.json',import.meta.url)));
const fail=(status,message)=>{throw Object.assign(new Error(message),{status});};
const assetFiles={'/council.css':'council.css','/':'index.html','/index.html':'index.html','/app.js':'app.js','/style.css':'style.css','/mark.svg':'mark.svg'};
const types={'html':'text/html; charset=utf-8','js':'text/javascript; charset=utf-8','css':'text/css; charset=utf-8','svg':'image/svg+xml'};
function response(res,status,value) {
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
  res.end(JSON.stringify(value));
}
async function json(req) {
  let received=0;
  const chunks=[];
  for await (const chunk of req) {
    received+=chunk.length;
    if (received>96*1024) fail(413,'Запрос слишком большой.');
    chunks.push(chunk);
  }
  try {
    const value=JSON.parse(Buffer.concat(chunks).toString() || '{}');
    if (!value || typeof value!=='object' || Array.isArray(value)) throw new Error();
    return value;
  } catch { fail(400,'Ожидался объект JSON.'); }
}
function report(room,access) {
  return {id:room.id, revision:room.revision, board:room.board,
    members:Object.keys(room.members), access, summaries:room.runs.map(({id,revision,startedAt,settings,results})=>({
      id,revision,startedAt,settings,results:results.map(({method,status,plan,metrics})=>({method,status,score:plan?.score.Q??null,metrics})),
    }))};
}
function requireOwner(access) { if (access!=='owner') fail(403,'Доступно владельцу комнаты.'); }
function requirePlayer(access,id) { if (access!=='owner' && access!==id) fail(403,'Можно изменить только профиль своего игрока.'); }
function requirePickPermission(access,id,room) {
  requirePlayer(access,id);
  if (access==='owner' && Object.hasOwn(room.members,id)) fail(403,'Этот игрок сам подтверждает и снимает свой пик.');
}
function checkedRevision(body,room) {
  if (body.revision!==room.revision) fail(409,'Доска уже изменилась. Загружена новая версия, повторите действие.');
}

export function createApp({dbFile=process.env.DB_FILE||'var/draft.sqlite',provider,guide,councilClient=makeCouncilClient(),
  positionMetaFile=process.env.POSITION_META_FILE}={}) {
  const positionMeta=loadPositionMeta(positionMetaFile);
  if (dbFile!==':memory:') mkdirSync(dirname(resolve(dbFile)),{recursive:true});
  const db=new DatabaseSync(dbFile);
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS rooms(id TEXT PRIMARY KEY, state TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS source_data(name TEXT PRIMARY KEY, value TEXT NOT NULL);`);
  const find=db.prepare('SELECT state FROM rooms WHERE id=?');
  const save=db.prepare('INSERT INTO rooms VALUES(?,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state');
  const readSource=db.prepare('SELECT value FROM source_data WHERE name=?');
  const writeSource=db.prepare('INSERT INTO source_data VALUES(?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value');
  const stored=readSource.get('opendota');
  let {catalog,meta}=stored ? JSON.parse(stored.value) : {catalog:baseCatalog,meta:sourceMeta};
  const annotations=new Map(baseCatalog.filter(h=>h.annotated).map(h=>[h.id,h]));
  catalog=catalog.map(h=>{
    const local=annotations.get(h.id);
    return local ? {...h,annotated:true,roles:local.roles,tags:local.tags} : h;
  });
  provider ??= opendota({key:process.env.OPENDOTA_API_KEY});
  guide=guide===undefined ? makeGuide(process.env) : guide;
  const sessions=new Map();
  const busy=new Set();
  const importLimits=new Map();
  const get=id=>{
    const row=find.get(id);
    if (!row) fail(404,'Комната не найдена.');
    return JSON.parse(row.state);
  };
  const write=room=>save.run(room.id,JSON.stringify(room));
  function authorize(req,room) {
    const value=req.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]{32})$/)?.[1];
    if (!value) fail(401,'Откройте комнату по приглашению или создайте новую.');
    const key=hash(value);
    if (room.owner===key) return 'owner';
    for (const [id,credential] of Object.entries(room.members)) if (credential===key) return id;
    fail(403,'Приглашение недействительно.');
  }
  function throttle(room,scope) {
    const key=room+':'+scope, now=Date.now();
    if ((importLimits.get(key)??0)>now) fail(429,'Подождите несколько секунд перед новым запросом.');
    if (importLimits.size>2000) for (const [id,exp] of importLimits) if (exp<=now) importLimits.delete(id);
    importLimits.set(key,now+5000);
  }
  const site=new Map(Object.entries(assetFiles).map(([path,name])=>[path,{
    bytes:readFileSync(new URL('../public/'+name,import.meta.url)),type:types[name.split('.').at(-1)],
  }]));
  const serial=new Map();
  const inRoom=async(id,fn)=>{
    const previous=serial.get(id) ?? Promise.resolve();
    const next=previous.catch(()=>{}).then(fn);
    serial.set(id,next);
    try { return await next; }
    finally { if (serial.get(id)===next) serial.delete(id); }
  };
  const server=createServer(async(req,res)=>{
    try {
      const url=new URL(req.url,'http://localhost');
      const method=req.method;
      const {pathname:path}=url;
      const asset=site.get(path);
      if (method==='GET' && asset) {
        res.writeHead(200,{'Content-Type':asset.type,'Cache-Control':'no-cache','X-Content-Type-Options':'nosniff',
          'Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; style-src 'self'; connect-src 'self'; img-src 'self' data:"});
        res.end(asset.bytes); return;
      }
      if (method==='GET' && path==='/api/catalog') {
        response(res,200,{heroes:catalog,positions,functions,scenarios:scenarios.map(({id,title,description})=>({id,title,description})),
          provider:{llm:Boolean(guide),metaSource:meta.source,metaAt:meta.fetchedAt},demo:sample('five')}); return;
      }
      if (method==='POST' && path==='/api/rooms') {
        const body=await json(req);
        const credential=token();
        const room={id:createId(),owner:hash(credential),members:{},revision:0,
          board:cleanBoard(body.board ?? sample(body.scenario),catalog),runs:[]};
        write(room);
        response(res,201,{...report(room,'owner'),token:credential}); return;
      }
      const match=/^\/api\/rooms\/([a-f0-9]{18})(?:\/(.*))?$/.exec(path);
      if (!match) fail(404,'Страница не найдена.');
      const [,roomId,action='']=match;
      const first=get(roomId);
      const access=authorize(req,first);
      if (method==='GET' && !action) { response(res,200,report(first,access)); return; }
      if(action==='council' && method==='GET'){
        const active=sessions.get(roomId);
        response(res,200,active?{stage:active.stage,events:active.events,revision:active.revision}:null);
        return;
      }
      const poolId=/^pool\/([a-z0-9]{1,22})$/.exec(action)?.[1];
      if (method==='GET' && poolId) {
        requirePlayer(access,poolId);
        const player=first.board.players.find(p=>p.id===poolId);
        if (!player) fail(404,'Игрок не найден.');
        if (player.profile?.status!=='available') { response(res,200,{roles:{}}); return; }
        const preview={...first.board,players:[{...player,roles:positions.map(r=>r.id),poolOnly:false,locked:null,floor:null}],
          allies:[],enemies:[],bans:[],limit:15,strictRoles:true};
        const ctx=prepare(preview,catalog,{...meta,positions:positionMeta});
        response(res,200,{roles:Object.fromEntries(positions.map(({id})=>[id,ctx.lists[poolId].filter(c=>c.role===id)])),
          rank:ctx.rank, metaAt:ctx.metaAt});
        return;
      }
      if (method==='GET' && /^runs\/[a-f0-9]{18}$/.test(action)) {
        const result=first.runs.find(x=>x.id===action.slice(5));
        if (!result) fail(404,'Расчёт не найден.');
        response(res,200,result); return;
      }
      if (method!=='POST' && method!=='PUT') fail(404,'Действие не найдено.');
      const body=await json(req);
      if (action==='meta' && method==='POST') {
        requireOwner(access); throttle(roomId,action);
        const fresh=await provider.meta();
        // Preserve ids already present in rooms if a hero is absent from a later snapshot.
        const byId=new Map([...catalog,...fresh.catalog].map(h=>[h.id,h]));
        catalog=[...byId.values()].sort((a,b)=>a.name.localeCompare(b.name));
        meta=fresh.meta;
        writeSource.run('opendota',JSON.stringify({catalog,meta}));
        response(res,200,{provider:{metaAt:meta.fetchedAt,metaSource:meta.source},heroes:catalog}); return;
      }
      if(action==='council' && method==='POST'){
        requireOwner(access);
        const active=sessions.get(roomId);
        if(!active) fail(409,'Обсуждение завершено.');
        if(body.cancel===true) active.controller.abort();
        else {
          checkedRevision(body,first);
          if(active.revision!==first.revision || active.stage==='Решение капитана') fail(409,'Запустите обсуждение заново с новым пожеланием.');
          if(!active.add(body.note)) fail(400,'Пустое сообщение или достигнут лимит реплик.');
        }
        response(res,200,{ok:true});return;
      }
      if (action==='runs' && method==='POST') {
        checkedRevision(body,first);
        if (busy.has(roomId)) fail(409,'Для этой комнаты уже идёт расчёт.');
        const method=body.method ?? 'compare';
        const council=method==='council';
        if(council) requireOwner(access);
        const study=typeof method==='string' && Object.hasOwn(comparisons,method);
        if (!council && !study && ![...modes,'compare'].includes(method)) fail(400,'Неизвестный способ подбора.');
        const fault=method==='lab3'?'none':body.fault ?? 'none';
        if (!(method==='lab4'?trials:faults).includes(fault)) fail(400,'Неизвестный тип сбоя.');
        if (study && body.llm===true) fail(400,'Эксперименты проводятся без LLM.');
        if (body.llm===true && !guide) fail(400,'Языковая модель не подключена.');
        const faultPlayer=body.faultPlayer ?? first.board.players[0].id;
        if (!first.board.players.some(p=>p.id===faultPlayer)) fail(400,'Игрок для сбоя не найден.');
        const settings={method,fault,faultPlayer,recover:body.recover===true,llm:body.llm===true,live:body.live!==false};
        const session=council?discussion(body.note):null;
        if(session){
          settings.llm=true; settings.live=false; settings.fault='none';
          session.protect=settings.protect=body.protect===true;
          session.revision=first.revision;
          sessions.set(roomId,session);
        }
        const frozenCatalog=catalog, frozenMeta={...meta,positions:positionMeta};
        busy.add(roomId);
        try {
          const startedAt=new Date().toISOString();
          const actual=settings.live ? await provider.matchups(first.board.enemies,frozenCatalog) : {byHero:{},warnings:[]};
          const ctx=prepare(first.board,frozenCatalog,frozenMeta,actual.byHero);
          const modeList=study?comparisons[method]:method==='compare' ? modes : [method];
          const results=council?await discuss(ctx,councilClient,session):[];
          if(session?.controller.signal.aborted) fail(409,'Обсуждение остановлено.');
          if(!council) for (const m of modeList) results.push(study?arbitrate(ctx,m,{...settings,revision:first.revision}):await run(ctx,m,{...settings,revision:first.revision,guide:settings.llm ? guide : null}));
          const involved=new Set([...first.board.enemies,...first.board.allies.map(x=>x.hero),...Object.values(ctx.lists).flatMap(xs=>xs.map(x=>x.hero))]);
          const payload={id:createId(), revision:first.revision, startedAt, settings, snapshot:first.board,
            data:{metaSource:ctx.metaSource,metaAt:ctx.metaAt,unavailableMatchups:actual.warnings,
              rank:ctx.rank, requestedRank:ctx.requestedRank, positionSource:ctx.positionSource,
              candidateCounts:ctx.counts, candidateSets:ctx.lists,
              inputs:{scoringVersion,publicMeta:Object.fromEntries(Object.entries(ctx.publicMeta).filter(([h])=>involved.has(+h))),
                heroMeta:Object.fromEntries(Object.entries(ctx.heroMeta).filter(([h])=>involved.has(+h))),
                positionStats:Object.fromEntries(Object.entries(ctx.positionStats).map(([role,rows])=>[role,
                  Object.fromEntries(Object.entries(rows).filter(([h])=>involved.has(+h)))])), positionMax:ctx.positionMax,
                heroes:frozenCatalog.filter(h=>involved.has(h.id)),matchups:Object.fromEntries(Object.entries(actual.byHero).filter(([h])=>involved.has(+h)))}},
            results};
          await inRoom(roomId,()=>{
            const room=get(roomId);
            authorize(req,room);
            room.runs=[payload,...room.runs].slice(0,40);
            write(room);
          });
          response(res,201,payload); return;
        } finally { sessions.delete(roomId); busy.delete(roomId); }
      }
      if (action==='profile' && method==='POST') {
        checkedRevision(body,first); requirePlayer(access,body.player);
        if (!first.board.players.some(p=>p.id===body.player)) fail(404,'Игрок не найден.');
        const draft=body.config ? cleanBoard({...first.board,
          players:first.board.players.map(p=>p.id===body.player
            ? {...body.config,id:p.id,locked:p.locked} : p)},catalog).players.find(p=>p.id===body.player) : null;
        throttle(roomId,body.player);
        const profile=await provider.profile(body.input);
        const updated=await inRoom(roomId,()=>{
          const room=get(roomId);
          requirePlayer(authorize(req,room),body.player);
          checkedRevision(body,room);
          const player=room.board.players.find(p=>p.id===body.player);
          if (draft) Object.assign(player,draft);
          player.profile=profile;
          room.revision++;
          write(room);
          return report(room,access);
        });
        response(res,200,updated); return;
      }
      const updated=await inRoom(roomId,()=>{
        const room=get(roomId), current=authorize(req,room);
        checkedRevision(body,room);
        if (action==='invite' && method==='POST') {
          requireOwner(current);
          if (!room.board.players.some(p=>p.id===body.player)) fail(404,'Игрок не найден.');
          const secret=token();
          room.members[body.player]=hash(secret);
          write(room);
          return {token:secret,player:body.player};
        }
        if (action==='board' && method==='PUT') {
          requireOwner(current);
          const cleaned=cleanBoard(body.board,catalog);
          for (const p of cleaned.players) {
            const previous=room.board.players.find(a=>a.id===p.id);
            if (JSON.stringify(previous?.locked??null)!==JSON.stringify(p.locked)) fail(400,'Подтверждайте и снимайте пики отдельной командой.');
            if (previous?.profile) p.profile=previous.profile;
          }
          if (room.board.players.some(p=>p.locked && !cleaned.players.some(next=>next.id===p.id))) fail(400,'Сначала снимите подтверждённый пик.');
          const removed=Object.keys(room.members).filter(id=>!cleaned.players.some(p=>p.id===id));
          for (const id of removed) delete room.members[id];
          room.board=cleaned;
        } else if (action==='player' && method==='PUT') {
          requirePlayer(current,body.player?.id);
          if (!room.board.players.some(p=>p.id===body.player?.id)) fail(404,'Игрок не найден.');
          const players=room.board.players.map(p=>p.id===body.player.id ?
            {...body.player,locked:p.locked} : p);
          const cleaned=cleanBoard({...room.board,players},catalog);
          for (const p of cleaned.players) {
            const prior=room.board.players.find(old=>old.id===p.id);
            if (prior.profile && (p.id!==body.player.id || !body.clearProfile)) p.profile=prior.profile;
          }
          room.board=cleaned;
        } else if (action==='confirm' && method==='POST') {
          requirePickPermission(current,body.player,room);
          const stored=room.runs.find(r=>r.id===body.run);
          if (!stored || stored.revision!==room.revision) fail(409,'Этот результат относится к старой версии драфта.');
          const result=stored.results.find(r=>r.method===body.method);
          const option=body.option ?? 0;
          if (!Number.isInteger(option) || option<0 || option>2) fail(400,'Неизвестный вариант состава.');
          const plan=option===0 ? result?.plan : result?.alternatives?.[option-1];
          const pick=plan?.picks.find(p=>p.player===body.player);
          const player=room.board.players.find(p=>p.id===body.player);
          if (!pick || !player || result.status!=='ready') fail(400,'В расчёте нет согласованного назначения для этого игрока.');
          // This snapshot is still current. Revalidate draft constraints from current board.
          const validation=cleanBoard({...room.board,players:room.board.players.map(p=>p.id===player.id ?
            {...p,locked:{hero:pick.hero,role:pick.role}} : p)},catalog);
          if (!validation.players.find(p=>p.id===player.id)?.locked || !isLegal(plan.picks,{lists:stored.data.candidateSets,board:room.board})) fail(400,'Назначение больше недопустимо.');
          player.locked={hero:pick.hero,role:pick.role};
        } else if (action==='unlock' && method==='POST') {
          requirePickPermission(current,body.player,room);
          const player=room.board.players.find(p=>p.id===body.player);
          if (!player?.locked) fail(400,'У игрока нет закреплённого пика.');
          player.locked=null;
        } else {
          fail(404,'Действие не найдено.');
        }
        room.revision++;
        write(room);
        return report(room,current);
      });
      response(res,200,updated);
    } catch(error) {
      if (!res.headersSent) {
        if (!error.status && !(error instanceof InputError)) console.error(error.name,error.message);
        response(res,error.status ?? (error instanceof InputError ? 400 : 500),
          {error:error.status || error instanceof InputError ? error.message : 'Внутренняя ошибка сервера.'});
      }
    }
  });
  server.on('close',()=>db.close());
  return server;
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const host=process.env.HOST||'127.0.0.1',port=Number(process.env.PORT||3000);
  createApp().listen(port,host,()=>console.log('Draft Council запущен: http://'+host+':'+port));
}
