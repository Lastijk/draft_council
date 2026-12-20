import { performance } from 'node:perf_hooks';
import { concessions, isLegal, search } from './domain.js';

export const trials = ['none','silence','stale','invalid','offline','inflated','withhold'];
export const comparisons = {
  lab3: ['quality','fair'],
  lab4: ['control','exposed','protected'],
};
const penalty = 0.25;

function transmit(reply, fault) {
  switch (fault) {
    case 'silence':
    case 'offline': return null;
    case 'stale': return {...reply, revision:reply.revision-1};
    case 'invalid': return {...reply, key:'invalid'};
    case 'inflated': return {...reply, value:reply.value+0.2};
    default: return reply;
  }
}

function validate(reply, expected, revision) {
  if (!reply) return 'timeout';
  if (reply.revision!==revision) return 'stale';
  if (reply.key!==expected.key) return 'invalid';
  if (reply.value!==expected.personal.value) return 'inflated';
  return null;
}

class Negotiator {
  constructor(player, list) {
    this.player=player;
    this.list=[...list].sort((a,b)=>b.personal.value-a.personal.value || b.priority-a.priority);
  }
  bid() { return this.list[0]; }
  alternatives() { return this.list.slice(1); }
  accepts(pick, functions) {
    const p=this.player;
    return this.list.includes(pick) && (p.locked || pick.role===p.preferred || !p.tradeNeed || functions.has(p.tradeNeed));
  }
}

function satisfied(picks, ctx, agents) {
  const functions = new Set([...ctx.board.allies,...picks].flatMap(p=>ctx.heroes[p.hero].tags));
  return picks.every(c=>agents.get(c.player).accepts(c,functions));
}

// Agents disclose their first choice, then submit remaining options under the same budget.
export function arbitrate(ctx, method, settings={}) {
  const start=performance.now();
  const trace=[];
  const revision=settings.revision ?? 0;
  const players=new Map(ctx.board.players.map(p=>[p.id,p]));
  const agents=new Map([...players].map(([id,p])=>[id,new Negotiator(p,ctx.lists[id])]));
  const target=settings.faultPlayer ?? ctx.board.players[0].id;
  const fault=['exposed','protected'].includes(method) ? settings.fault ?? 'none' : 'none';
  const recover=method==='protected';
  const weight=method==='quality' ? 0 : penalty;
  const metrics={rounds:2, rejected:0, fallbacks:0, conflicts:0, timeouts:0, weight};
  const log=(round,type,from,to,data={})=>trace.push({seq:trace.length+1,round,type,from,to,revision,...data});
  const received={};
  const reserve=new Set();
  const best=new Map();
  const first=[];
  const packet=c=>({key:c.key,hero:c.hero,role:c.role,player:c.player,value:c.personal.value,revision});
  for (const [id] of players) {
    const list=ctx.lists[id];
    best.set(id,Math.max(0,...list.map(c=>c.personal.value)));
    received[id]=[];
    if (!list.length) {
      log(1,'decline','coordinator',null,{player:id});
      continue;
    }
    log(1,'request','coordinator',id);
    const candidate=agents.get(id).bid();
    const reply=transmit(packet(candidate),id===target ? fault : 'none');
    const reason=validate(reply,candidate,revision);
    if (reason) {
      if (reply) {
        metrics.rejected++;
        log(1,'bad_bid',id,'coordinator',{reason,receivedRevision:reply.revision,received:reply,expected:packet(candidate)});
      } else {
        metrics.timeouts++;
        log(1,'timeout','coordinator',null,{player:id});
      }
      if (!recover) continue;
      metrics.fallbacks++;
      log(1,'retry','coordinator',id);
      const retry=transmit(packet(agents.get(id).bid()),fault==='offline'?fault:'none');
      if (validate(retry,candidate,revision)) {
        metrics.timeouts++;
        log(1,'timeout','coordinator',null,{player:id});
        reserve.add(id);
        log(1,'reserve','coordinator',null,{player:id});
      }
    }
    // Only canonical values from the frozen board enter scoring.
    received[id].push(candidate);
    log(1,'bid',reserve.has(id)?'coordinator':id,reserve.has(id)?null:'coordinator',{player:id,pick:packet(candidate),reserve:reserve.has(id)});
    for (const other of first) {
      if (other.hero!==candidate.hero && other.role!==candidate.role) continue;
      metrics.conflicts++;
      log(1,'conflict','coordinator',null,{players:[other.player,id],pick:packet(candidate),
        sameHero:other.hero===candidate.hero,sameRole:other.role===candidate.role});
    }
    first.push(candidate);
  }

  for (const [id,player] of players) {
    if (!received[id].length) continue;
    const remaining=agents.get(id).alternatives();
    if (!remaining.length) continue;
    const local=reserve.has(id);
    if (!local) log(2,'request','coordinator',id,{alternatives:true});
    const hidden=id===target && fault==='withhold';
    const offered=hidden ? [] : remaining;
    const options=offered.map(c=>({...packet(c),loss:best.get(id)-c.personal.value,
      need:c.role!==player.preferred ? player.tradeNeed : null}));
    log(2,'package',local?'coordinator':id,local?null:'coordinator',{player:id,options,reserve:local});
    received[id].push(...offered);
    if (received[id].length!==ctx.lists[id].length && recover) {
      metrics.fallbacks++;
      log(2,'restore','coordinator',null,{player:id,count:remaining.length});
      received[id]=ctx.lists[id];
    }
  }

  const loss=picks=>Math.max(...picks.map(c=>best.get(c.player)-c.personal.value));
  const allowed=picks=>satisfied(picks,ctx,agents);
  const focus=ctx.board.players.find(p=>!p.locked)?.id;
  const result=search(ctx,received,allowed,settings.limit??3,focus,(score,picks)=>score.Q-weight*loss(picks)+(settings.bonus?.(picks)??0));
  const variants=result.plan ? [result.plan,...result.alternatives] : [];
  metrics.examined=result.visited;
  metrics.variants=variants.length;
  metrics.violations=variants.filter(p=>!isLegal(p.picks,ctx)||!allowed(p.picks)).length;
  if (metrics.violations) throw new Error('Недопустимый результат арбитража');
  for (const [option,plan] of variants.entries()) {
    plan.concessions=concessions(plan,ctx);
    plan.maxLoss=loss(plan.picks);
    plan.objective=plan.score.Q-weight*plan.maxLoss;
    log(2,'decision','coordinator',null,{option,score:plan.score.Q,maxLoss:plan.maxLoss,objective:plan.objective});
    for (const c of plan.picks) {
      if (reserve.has(c.player)) {
        log(2,'reserved_pick','coordinator',null,{player:c.player,pick:packet(c),option});
      } else {
        log(2,'award','coordinator',c.player,{pick:packet(c),option});
        log(2,'accept',c.player,'coordinator',{pick:packet(c),option});
      }
    }
  }
  const plan=result.plan;
  const status=plan?'ready':'not_found';
  metrics.maxLoss=plan?.maxLoss??null;
  metrics.minimum=plan?.score.minimum??null;
  metrics.objective=plan?.objective??null;
  log(2,'result','coordinator',null,{status,score:plan?.score.Q??null,variants:variants.length});
  const messages=trace.filter(e=>e.to!==null);
  metrics.messages=messages.length;
  metrics.messageBytes=messages.reduce((n,e)=>n+Buffer.byteLength(JSON.stringify(e)),0);
  metrics.elapsedMs=performance.now()-start;
  return {method,status,plan,alternatives:result.alternatives,trace,metrics,concessions:plan?.concessions??[]};
}
