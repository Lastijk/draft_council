import { performance } from 'node:perf_hooks';
import { search, concessions, isLegal } from './domain.js';

export const modes = ['exact','bids','negotiation'];
export const faults = ['none','silence','stale','invalid'];
export const maxRounds = 3;
const maxOptions = 3;
const pair = c => ({hero:c.hero, role:c.role, value:c.personal.value, player:c.player});

class PlayerAgent {
  constructor(player, candidates) {
    this.player=player;
    this.candidates=candidates;
    this.bestPersonal=Math.max(0,...candidates.map(c=>c.personal.value));
    this.sent=new Map();
  }

  eligible(request) {
    const unsent=this.candidates.filter(c=>!this.sent.has(c.key));
    return [...unsent.filter(c=>!request.avoidRoles.includes(c.role) && !request.avoidHeroes.includes(c.hero)),
      ...unsent.filter(c=>request.avoidRoles.includes(c.role) || request.avoidHeroes.includes(c.hero))];
  }

  async offer(request, guide) {
    const options=this.eligible(request);
    if (!options.length) return [];
    const suggested=guide ? await guide(options,request) : null;
    const chosen=options.find(c=>c.key===suggested?.key) ?? options[0];
    let chosenList=[chosen];
    if (request.alternatives) {
      chosenList=options;
    } else if (request.negotiate && request.round>1) {
      const preferred=this.player.preferred;
      const alternative=options.find(c=>c.key!==chosen.key && c.role!==chosen.role &&
        (c.role===preferred || chosen.role===preferred));
      if (alternative) chosenList.push(alternative);
    }
    for (const c of chosenList) this.sent.set(c.key,c);
    return chosenList.map((candidate,index)=>({candidate,
      explanation:index===0 ? suggested?.reason ?? null : null,
      condition:request.negotiate && candidate.role!==this.player.preferred && !this.player.locked ?
        {maxLoss:this.player.floor===null ? null : Math.max(0,this.bestPersonal-this.player.floor),
          hero:candidate.hero, need:this.player.tradeNeed} : null,
    }));
  }

  respond(candidate) {
    return this.sent.has(candidate.key) && this.candidates.some(x=>x.key===candidate.key) &&
      (this.player.floor===null || this.player.locked || candidate.personal.value>=this.player.floor);
  }
}

export async function run(ctx, method, settings={}) {
  const start=performance.now(), trace=[];
  const revision=settings.revision ?? 0;
  const log=(round,type,from,to,data={})=>trace.push({seq:trace.length+1,round,type,from,to,revision,...data});
  const ids=ctx.board.players.map(p=>p.id);
  const focus=ctx.board.players.find(p=>!p.locked)?.id;
  const metrics={ examined:0, rounds:0, messages:0, messageBytes:0, rejected:0, fallbacks:0, llmFailures:0,
    firstScore:null, firstRound:null, variants:0 };
  let result={plan:null,alternatives:[]}, status='not_found';
  function recordFirst(round) {
    if (result.plan && metrics.firstRound===null) {
      metrics.firstScore=result.plan.score.Q;
      metrics.firstRound=round;
    }
  }
  if (method==='exact') {
    log(0,'search','coordinator',null,{candidateCounts:Object.fromEntries(ids.map(id=>[id,ctx.lists[id].length]))});
    result=search(ctx,ctx.lists,undefined,maxOptions,focus);
    metrics.examined=result.visited;
    recordFirst(0);
    if (!result.plan && ids.every(id=>ctx.counts[id]===ctx.lists[id].length)) status='infeasible';
  } else {
    const actors=Object.fromEntries(ctx.board.players.map(p=>[p.id,new PlayerAgent(p,ctx.lists[p.id])]));
    const received=Object.fromEntries(ids.map(id=>[id,[]]));
    const conditions=Object.fromEntries(ids.map(id=>[id,new Map()]));
    const latest=new Map();
    let requests=ids.map(id=>[id,[],[]]);
    function acceptBids(id,bids,round) {
      for (const bid of bids) {
        const c=bid.candidate;
        const reason=bid.revision!==revision ? 'stale' : !ctx.lists[id].some(x=>x.key===c.key) ? 'invalid' : null;
        if (reason) {
          log(round,'bad_bid',id,'coordinator',{reason,receivedRevision:bid.revision});
          metrics.rejected++;
          continue;
        }
        if (received[id].some(x=>x.key===c.key)) continue;
        log(round,bid.condition && round>1 ? 'counter' : 'bid',id,'coordinator',
          {pick:pair(c),condition:bid.condition,reason:bid.explanation});
        received[id].push(c);
        if (bid.condition) conditions[id].set(c.key,bid.condition);
      }
    }
    function honorsConditions(picks) {
      const tags=new Set([...picks,...ctx.board.allies].flatMap(p=>ctx.heroes[p.hero].tags));
      return picks.every(c=>{
        const need=conditions[c.player].get(c.key)?.need;
        return actors[c.player].respond(c) && (!need || tags.has(need));
      });
    }
    function selectPlans() {
      result=search(ctx,received,honorsConditions,maxOptions,focus);
      metrics.examined+=result.visited;
    }
    for (let round=1; round<=maxRounds && requests.length; round++) {
      metrics.rounds=round;
      const inputs=requests.map(([id,avoidRoles,avoidHeroes])=>{
        const request={avoidRoles,avoidHeroes,round,negotiate:method==='negotiation',
          needs:ctx.board.required,opponents:ctx.board.enemies};
        log(round,'request','coordinator',id,request);
        return {id,request};
      });
      const offers=await Promise.all(inputs.map(async ({id,request})=>{
        const fault=round===1 && id===(settings.faultPlayer ?? ids[0]) ? settings.fault : 'none';
        if (fault==='silence') return {fault};
        if (fault==='stale' || fault==='invalid') return {fault};
        const guide=settings.guide && (round===1 || method==='negotiation') ? async (options,request)=>{
          try { return await settings.guide(options,request,ctx); }
          catch { metrics.llmFailures++; log(round,'llm_error',id,null); return null; }
        } : null;
        return {proposals:await actors[id].offer(request,guide)};
      }));

      for (const [idx,{id,request}] of inputs.entries()) {
        const {fault,proposals}=offers[idx];
        let bids=proposals;
        if (fault) {
          if (fault==='silence') log(round,'timeout','coordinator',null,{player:id});
          else acceptBids(id,[{revision:fault==='stale' ? revision-1 : revision,
            candidate:{key:'invalid'}}],round);
          if (!settings.recover) continue;
          metrics.fallbacks++;
          log(round,'fallback','coordinator',null,{player:id});
          bids=await actors[id].offer(request,null);
        }
        if (!bids.length) log(round,'decline',id,'coordinator');
        acceptBids(id,bids.map(b=>({...b,revision})),round);
        if (bids[0]) latest.set(id,bids[0].candidate);
      }

      selectPlans();
      if (result.plan && isLegal(result.plan.picks,ctx)) {
        recordFirst(round);
        break;
      }

      const collisions=new Map();
      for (const id of ids) {
        const current=latest.get(id);
        if (!current) continue;
        const others=ids.filter(x=>x!==id).map(x=>latest.get(x)).filter(Boolean);
        const clashing=others.filter(x=>x.role===current.role || x.hero===current.hero);
        if (!clashing.length) continue;
        collisions.set(id,clashing);
        if (id<clashing[0].player) log(round,'conflict','coordinator',null,{players:[id,...clashing.map(c=>c.player)],pick:pair(current)});
      }
      requests=[];
      for (const id of ids) {
        const clashes=collisions.get(id) ?? [];
        const current=latest.get(id);
        // Basic bidding asks the lower-ranked bids to move. Negotiation invites both sides to offer concessions.
        const lower=clashes.some(c=>c.priority>current.priority ||
          (c.priority===current.priority && c.player<id));
        if (method==='bids' && clashes.length && !lower) continue;
        if (method==='bids' && collisions.size && !clashes.length && received[id].length) continue;
        const avoid=clashes.length ? clashes : [...latest.values()].filter(c=>c.player!==id);
        if (actors[id].sent.size<ctx.lists[id].length) requests.push([id,avoid.map(c=>c.role),avoid.map(c=>c.hero)]);
      }
    }

    const remaining=ids.filter(id=>actors[id].sent.size<ctx.lists[id].length);
    if (result.alternatives.length+1<maxOptions && remaining.length &&
        (!settings.fault || settings.fault==='none' || settings.recover)) {
      const round=++metrics.rounds;
      const request={avoidRoles:[],avoidHeroes:[],round,negotiate:method==='negotiation',alternatives:true,
        needs:ctx.board.required,opponents:ctx.board.enemies};
      for (const id of remaining) {
        log(round,'request','coordinator',id,request);
        const offers=await actors[id].offer(request,null);
        acceptBids(id,offers.map(b=>({...b,revision})),round);
      }
      selectPlans();
      recordFirst(round);
    }
    if (result.plan) {
      for (const [option,variant] of [result.plan,...result.alternatives].entries()) {
        for (const c of variant.picks) {
          log(metrics.rounds,'award','coordinator',c.player,{pick:pair(c),option});
          log(metrics.rounds,'accept',c.player,'coordinator',{pick:pair(c),option});
        }
      }
    }
  }
  const {plan}=result;
  const alternatives=result.alternatives.map(option=>({...option,concessions:concessions(option,ctx)}));
  metrics.variants=plan ? 1+alternatives.length : 0;
  if (plan) status='ready';
  log(metrics.rounds,'result','coordinator',null,{status,score:plan?.score.Q ?? null,variants:metrics.variants});
  const messages=trace.filter(e=>e.to!==null);
  metrics.messages=messages.length;
  metrics.messageBytes=messages.reduce((sum,e)=>sum+Buffer.byteLength(JSON.stringify(e)),0);
  return {method,status,plan,alternatives,trace,metrics:{...metrics,elapsedMs:performance.now()-start},
    concessions:concessions(plan,ctx)};
}

export function makeGuide(config, fetcher=fetch) {
  const {LLM_ENDPOINT:url,LLM_MODEL:model,LLM_API_KEY:key}=config;
  if (!url || !model || !key) return null;
  const endpoint=new URL(url);
  if (!['https:','http:'].includes(endpoint.protocol)) throw new Error('Invalid LLM endpoint');
  return async (options,request,ctx)=>{
    const candidates=options.map(({key,hero,role,personal,metaScore,matchupScore,matchupCount})=>({
      key, hero:ctx.heroes[hero].name,role, utility:Number(personal.value.toFixed(3)),
      meta:metaScore, matchup:matchupCount ? matchupScore : null, functions:ctx.heroes[hero].tags,
    }));
    const r=await fetcher(endpoint,{method:'POST',redirect:'error',signal:AbortSignal.timeout(6000),
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+key},
      body:JSON.stringify({model,messages:[
        {role:'system',content:'Select one provided candidate using the listed functions, preferences and conflicts. Reply only as JSON {"key":"candidate key","reason":"one brief sentence in Russian"}. Do not invent a hero, statistic or role.'},
        {role:'user',content:JSON.stringify({candidates,request})},
      ]})});
    if (!r.ok) throw new Error('LLM provider returned an error');
    const body=await r.json();
    const output=JSON.parse(body.choices[0].message.content);
    if (!options.some(c=>c.key===output.key) || typeof output.reason!=='string') throw new Error('Invalid LLM proposal');
    return {key:output.key,reason:output.reason.slice(0,220)};
  };
}
