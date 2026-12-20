import { functions, expert, secondaryPositions } from './catalog.js';

export class InputError extends Error {}
const need = (ok, error) => { if (!ok) throw new InputError(error); };
export const positions = [1,2,3,4,5];
export const scoringVersion = 3;
const unique = values => [...new Set(values)];
const average = (arr, fallback=.5) => arr.length ? arr.reduce((a,b)=>a+b,0)/arr.length : fallback;
const finiteUnit = x => typeof x === 'number' && x >= 0 && x <= 1;
const clamp = x => Math.min(1,Math.max(0,x));
const winRate = ([n,w]) => (w+25)/(n+50);
const MAX_CANDIDATES = 12;
const historicalWeight = .2;

export function cleanBoard(body, catalog) {
  const heroIds = new Set(catalog.map(h=>h.id));
  const hero = h => { need(Number.isInteger(h) && heroIds.has(h), 'Неизвестный герой. Обновите каталог.'); return h; };
  const role = r => { need(positions.includes(r), 'Позиция должна быть от 1 до 5.'); return r; };
  const heroList = (items, cap) => {
    need(Array.isArray(items) && items.length <= cap, 'Недопустимый размер списка героев.');
    return unique(items.map(hero));
  };
  need(body && typeof body === 'object' && Array.isArray(body.players) && body.players.length>=1 && body.players.length<=5, 'Нужно от одного до пяти игроков.');
  const players = body.players.map(p => {
    need(p && typeof p === 'object' && typeof p.id === 'string' && /^[a-z0-9]{1,22}$/.test(p.id), 'Недопустимый ID игрока.');
    const allowedRoles = unique((Array.isArray(p.roles) ? p.roles : []).map(role)).sort();
    const preferred = role(p.preferred);
    need(allowedRoles.includes(preferred), 'Желаемая позиция должна быть среди допустимых.');
    const pool = heroList(p.pool, 50);
    need(p.comfort == null || typeof p.comfort === 'object', 'Недопустимая оценка комфорта.');
    const comfort = Object.fromEntries(pool.filter(id=>finiteUnit(p.comfort?.[id])).map(id=>[id,p.comfort[id]]));
    const locked = p.locked ? { hero:hero(p.locked.hero), role:role(p.locked.role) } : null;
    const poolOnly = typeof p.poolOnly==='boolean' ? p.poolOnly : null;
    need(!locked || allowedRoles.includes(locked.role) && (poolOnly!==true || !pool.length || pool.includes(locked.hero)), 'Закреплённый выбор должен входить в разрешённые позиции и героев игрока.');
    const floor = p.floor === null || p.floor === undefined ? null : p.floor;
    need(floor === null || finiteUnit(floor),'Порог личной оценки должен быть от 0 до 1.');
    const tradeNeed=Object.hasOwn(functions,p.tradeNeed) ? p.tradeNeed : null;
    return {id:p.id, name:(typeof p.name === 'string' ? p.name.trim().slice(0,40) : '') || 'Игрок',
      wish:typeof p.wish==='string'?p.wish.trim().slice(0,350):'', preferred, roles:allowedRoles, pool, poolOnly, comfort, locked, floor, tradeNeed};
  });
  need(unique(players.map(p=>p.id)).length === players.length, 'Игроки не могут повторяться.');
  const enemies = heroList(body.enemies, 5), bans = heroList(body.bans, 24);
  need(Array.isArray(body.allies) && body.allies.length+players.length<=5, 'У союзной команды пять мест, включая участников комнаты.');
  const allies = body.allies.map(p => {
    need(p && typeof p==='object','Неверный союзный пик.');
    return { hero:hero(p.hero), role:p.role == null ? null : role(p.role) };
  });
  const reserved = [...allies, ...players.flatMap(p=>p.locked ? [p.locked] : [])];
  const allHeroes = [...enemies,...bans,...reserved.map(p=>p.hero)];
  const allRoles = reserved.map(p=>p.role).filter(p=>p!==null);
  need(unique(allHeroes).length===allHeroes.length, 'Герой одновременно находится в нескольких пиках или бане.');
  need(unique(allRoles).length===allRoles.length, 'Закреплённые позиции повторяются.');
  const required = Array.isArray(body.required) ? unique(body.required.filter(x=>Object.hasOwn(functions,x))) : [];
  const rank = body.rank ?? 'auto';
  need(['auto','all','1','2','3','4','5','6','7','8'].includes(rank), 'Неизвестный диапазон ранга.');
  const limit = body.limit ?? 10;
  need(Number.isInteger(limit) && limit>=2 && limit<=MAX_CANDIDATES, 'Число кандидатов на игрока должно быть от 2 до 12.');
  return { players, enemies, bans, allies, required, rank, limit, strictRoles:body.strictRoles === true };
}

function personal(p, hero, role, publicMeta) {
  const s = p.profile?.heroes?.[hero.id];
  const older = p.profile?.olderHeroes?.[hero.id];
  const n = s?.n ?? null;
  const evidence = (n??0) + historicalWeight*(older?.n??0);
  const wins = (s?.w??0) + historicalWeight*(older?.w??0);
  const p0 = publicMeta[hero.id] ? winRate(publicMeta[hero.id]) : .5;
  const e = p.profile?.status==='available' ? Math.min(1,Math.log1p(evidence)/Math.log(101)) : .5;
  const win = (wins + 20*p0)/(evidence+20);
  const performance = clamp(.5+3*(win-p0));
  const comfort = p.comfort[hero.id] ?? .5;
  const position = role===p.preferred ? 1 : .65;
  const favorite = Number(p.pool.includes(hero.id));
  return { value:.20*comfort+.37*e+.23*performance+.15*position+.05*favorite,
    comfort, experience:e, win, performance, position, matches:n, wins:s?.w??null,
    olderMatches:older?.n??null, olderWins:older?.w??null, evidence, baseline:p0 };
}

const order = (a,b) => b.priority-a.priority || a.role-b.role || a.hero-b.hero;

function positionMeta(hero, role, evidence, ctx) {
  const aggregate = ctx.heroMeta[hero.id] ?? .5;
  const roleData = ctx.positionStats[role]?.[hero.id];
  const experience = evidence/(evidence+25);
  const kind = !hero.roles.includes(role) ? 'unlisted' :
    secondaryPositions[hero.id]?.includes(role) ? 'secondary' : 'usual';
  const prior = { usual:1, secondary:.5+.25*experience, unlisted:.3+.25*experience }[kind];
  const aggregateEstimate = .5 + prior*(aggregate-.5) - .34*(1-prior);
  if (!roleData) return { value:aggregateEstimate, kind, roleFit:prior, stats:null };

  const [n,w] = roleData;
  const confidence = n/(n+150);
  const popularity = Math.sqrt(n/ctx.positionMax[role]);
  const observed = .90*clamp(.5+5*(w/n-.5))+.10*popularity;
  return { value:aggregateEstimate+confidence*(observed-aggregateEstimate), kind,
    roleFit:prior+confidence*(1-prior), stats:{matches:n,wins:w} };
}

export function prepare(board, catalog, meta, matchupData={}) {
  const heroes = Object.fromEntries(catalog.map(h=>[h.id,h]));
  const hasRank = r=>Object.values(meta.byRank[r]??{}).some(([n])=>n>0);
  const ranks=board.players.map(p=>Math.trunc((p.profile?.rank??0)/10)).filter(r=>r>0&&hasRank(r)).sort((a,b)=>a-b);
  const autoRank=String(ranks[Math.floor((ranks.length-1)/2)]??'all');
  const requested=board.rank==='auto' ? autoRank : board.rank;
  const rank=hasRank(requested) ? requested : autoRank;
  const overallMeta=meta.byRank.all??{};
  const rankMeta=Object.fromEntries(Object.entries(meta.byRank[rank]??{}).filter(([, [n]])=>n>0));
  const publicMeta={...overallMeta,...rankMeta};
  const rankMax=Math.max(1,...Object.values(rankMeta).map(([n])=>n));
  const overallMax=Math.max(1,...Object.values(overallMeta).map(([n])=>n));
  const heroMeta=Object.fromEntries(Object.entries(publicMeta).map(([id,counts])=>[id,
    .9*clamp(.5+5*(winRate(counts)-.5))+.1*Math.sqrt(counts[0]/(rankMeta[id]?rankMax:overallMax))]));
  const positionRank=meta.positions?.byRank?.[requested] ? requested : rank;
  const positionStats=meta.positions?.byRank?.[positionRank]??{};
  const positionMax=Object.fromEntries(Object.entries(positionStats).map(([role,stats])=>[role,
    Math.max(1,...Object.values(stats).map(([n])=>n))]));
  const ctx={board,heroes,publicMeta,overallMeta,heroMeta,matchupData,rank,requestedRank:requested,
    metaSource:meta.source,metaAt:meta.fetchedAt,positionStats,positionMax,
    positionSource:Object.keys(positionStats).length ? {source:meta.positions.source,patch:meta.positions.patch,
      asOf:meta.positions.asOf,rank:positionRank} : null};
  const enemyByHero=Object.fromEntries(catalog.map(h=>[h.id,board.enemies.map(e=>matchup(h.id,e,ctx))]));
  const unavailable = new Set([...board.enemies,...board.bans,...board.allies.map(a=>a.hero)]);
  const filled = new Set(board.allies.map(a=>a.role));
  const lists = {};
  const counts = {};
  for (const p of board.players) {
    const claimed = board.players.filter(q=>q.id!==p.id).flatMap(q=>q.locked ? [q.locked] : []);
    const restrictPool=p.poolOnly ?? (p.profile?.status!=='available');
    const pool = restrictPool && p.pool.length ? p.pool.map(id=>heroes[id]) : catalog;
    const eligible = [];
    const add = (h,r) => {
      const value = personal(p,h,r,publicMeta);
      if (!p.locked && p.floor !== null && value.value < p.floor) return;
      const roleMeta=positionMeta(h,r,value.evidence,ctx);
      const known=enemyByHero[h.id];
      const matchupScore=.5 + roleMeta.roleFit*(average(known.map(m=>m.value))-.5);
      const metaScore=roleMeta.value;
      const priority=.45*value.value+.35*metaScore+.20*matchupScore;
      eligible.push({key:h.id+':'+r, player:p.id, hero:h.id, role:r, personal:value,
        priority, metaScore, roleMeta, matchupScore, matchupCount:known.filter(m=>m.source!=='prior').length});
    };
    if (p.locked) add(heroes[p.locked.hero],p.locked.role);
    else for (const h of pool) {
      if (unavailable.has(h.id) || claimed.some(x=>x.hero===h.id)) continue;
      for (const r of p.roles) {
        if (filled.has(r) || claimed.some(x=>x.role===r)) continue;
        if (board.strictRoles && !h.roles.includes(r)) continue;
        add(h,r);
      }
    }
    eligible.sort(order);
    counts[p.id] = eligible.length;
    const byRole=unique(eligible.map(x=>x.role)).map(r=>eligible.filter(x=>x.role===r));
    const limit=Math.max(board.limit,byRole.length);
    const selected=[];
    for (let i=0; selected.length<Math.min(eligible.length,limit); i++) {
      for (const group of byRole) if (group[i] && selected.length<limit) selected.push(group[i]);
    }
    lists[p.id] = selected.sort(order);
  }
  return {...ctx,enemyByHero,lists,counts};
}

function matchup(a,b,ctx) {
  const row = ctx.matchupData[a]?.[b];
  if (row && row.n>=25) {
    const base = ctx.overallMeta[a];
    const prior = base ? winRate(base) : .5;
    const relative = (row.w + 50*prior)/(row.n+50) - prior;
    return { value:clamp(.5+3*relative), source:'OpenDota' };
  }
  const v = expert.counters[a+':'+b];
  return v===undefined ? {value:.5,source:'prior'} : {value:v,source:'expert'};
}

function synergy(a,b,ctx) {
  const explicit=expert.synergy[[a,b].sort((x,y)=>x-y).join(':')];
  if (explicit!==undefined) return {value:explicit,source:'expert'};
  const left=ctx.heroes[a], right=ctx.heroes[b];
  if (!left?.annotated || !right?.annotated) return {value:.5,source:'prior'};
  const complements=(first,second)=>
    left.tags.includes(first) && right.tags.includes(second) ||
    right.tags.includes(first) && left.tags.includes(second);
  const value=.5 + .07*Number(complements('control','damage')) +
    .06*Number(complements('initiate','control')) +
    .05*Number(complements('save','frontline'));
  return {value,source:'tags'};
}

export function evaluate(picks, ctx) {
  const team = [...ctx.board.allies,...picks];
  const ids = team.map(p=>p.hero);
  const teamStats = [], synergies = [], opponent = [];
  let knownSynergy = 0, tagsSynergy=0;
  for (const [i,pick] of team.entries()) {
    const {hero:h,role}=pick;
    const meta=pick.roleMeta ?? (role==null ? null : positionMeta(ctx.heroes[h],role,0,ctx));
    teamStats.push(meta?.value??ctx.heroMeta[h]??.5);
    for (const j of ids.slice(i+1)) {
      const s=synergy(h,j,ctx);
      if (s.source==='expert') knownSynergy++;
      if (s.source==='tags') tagsSynergy++;
      synergies.push(s.value);
    }
    const roleFit=meta?.roleFit??1;
    for (const m of ctx.enemyByHero[h]) opponent.push({...m,value:.5+roleFit*(m.value-.5)});
  }
  const covered = new Set(ids.flatMap(id=>ctx.heroes[id]?.tags ?? []));
  const missing = ctx.board.required.filter(tag=>!covered.has(tag));
  const individual = picks.map(x=>x.personal.value);
  const mean = average(individual);
  const minimum = individual.length ? Math.min(...individual) : .5;
  const M=average(teamStats), S=average(synergies), K=average(opponent.map(x=>x.value));
  const D=ctx.board.required.length ? missing.length/ctx.board.required.length : 0;
  return {Q:.25*mean+.10*minimum+.30*M+.15*S+.20*K-.10*D, mean, minimum, M,S,K,D,missing,
    coverage:{meta:ids.filter(id=>ctx.publicMeta[id]).length, heroes:ids.length, synergy:knownSynergy,tagsSynergy,
      synergyTotal:synergies.length, opponent:opponent.filter(x=>x.source!=='prior').length,
      opponentLive:opponent.filter(x=>x.source==='OpenDota').length, opponentTotal:opponent.length}};
}

export function isLegal(picks, ctx) {
  if (!Array.isArray(picks) || picks.length!==ctx.board.players.length) return false;
  const players = new Set(), heroes = new Set(), roles = new Set();
  for (const p of picks) {
    if (!Object.hasOwn(ctx.lists,p.player) || !ctx.lists[p.player].some(c=>c.hero===p.hero && c.role===p.role)) return false;
    if (players.has(p.player) || heroes.has(p.hero) || roles.has(p.role)) return false;
    players.add(p.player); heroes.add(p.hero); roles.add(p.role);
  }
  return true;
}

function compare(a,b) {
  if (!b) return 1;
  return a.rank-b.rank || a.score.Q-b.score.Q || a.score.minimum-b.score.minimum || a.score.mean-b.score.mean;
}

export function search(ctx, lists=ctx.lists, accepts=()=>true, limit=1, focus=null, rank=score=>score.Q) {
  const players = ctx.board.players.map(p=>p.id).sort((a,b)=>lists[a].length-lists[b].length || a.localeCompare(b));
  const best=[], byHeroes=[], byFocus=[];
  let visited=0;
  const picks=[], heroes=new Set(), roles=new Set();
  function keep(target, plan, key) {
    if (target.length>=limit && compare(plan,target.at(-1))<=0) return;
    const duplicate=target.findIndex(p=>p.key===key);
    if (duplicate!==-1) {
      if (compare(plan,target[duplicate])<=0) return;
      target.splice(duplicate,1);
    }
    target.push({...plan,key});
    target.sort((a,b)=>compare(b,a));
    if (target.length>limit) target.pop();
  }
  function visit(depth) {
    if (depth===players.length) {
      visited++;
      if (!accepts(picks)) return;
      const ordered=[...picks].sort((a,b)=>a.player.localeCompare(b.player));
      const signature=ordered.map(p=>p.key).join(',');
      const heroSet=[...heroes].sort((a,b)=>a-b).join(',');
      const plan={picks:ordered,score:evaluate(picks,ctx),signature,heroSet};
      plan.rank=rank(plan.score,ordered);
      keep(best,plan,signature);
      if (limit>1) {
        keep(byHeroes,plan,heroSet);
        if (focus) keep(byFocus,plan,ordered.find(p=>p.player===focus).hero);
      }
      return;
    }
    for (const c of lists[players[depth]]) {
      if (heroes.has(c.hero) || roles.has(c.role)) continue;
      picks.push(c); heroes.add(c.hero); roles.add(c.role);
      visit(depth+1);
      picks.pop(); heroes.delete(c.hero); roles.delete(c.role);
    }
  }
  visit(0);
  const varied=[...byFocus];
  for (const plan of byHeroes) {
    if (varied.length<limit && !varied.some(x=>x.heroSet===plan.heroSet)) varied.push(plan);
  }
  for (const plan of best) {
    if (varied.length<limit && !varied.some(x=>x.signature===plan.signature)) varied.push(plan);
  }
  const plans=varied.sort((a,b)=>compare(b,a)).map(({picks,score})=>({picks,score}));
  return {plan:plans[0]??null, alternatives:plans.slice(1), visited};
}

export function concessions(plan, ctx) {
  if (!plan) return [];
  return plan.picks.map(p=>({
    player:p.player, role:p.role, loss:Math.max(0,...ctx.lists[p.player].map(c=>c.personal.value-p.personal.value)),
    changed:p.role!==ctx.board.players.find(x=>x.id===p.player).preferred,
  }));
}
