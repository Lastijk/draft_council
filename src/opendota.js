import { InputError } from './domain.js';
import { makeCatalog } from './catalog.js';

const months=180;
export function accountId(input) {
  if (typeof input !== 'string') throw new InputError('Вставьте ссылку на профиль или числовой ID.');
  const value=input.trim();
  let raw=value;
  if (!/^\d{1,20}$/.test(value)) {
    try {
      const u=new URL(/^https?:\/\//i.test(value) ? value : 'https://'+value);
      const valid=['dotabuff.com','www.dotabuff.com','opendota.com','www.opendota.com'].includes(u.hostname);
      const m=/^\/players\/(\d{1,20})(?:\/|$)/.exec(u.pathname);
      if (!valid || u.username || u.password || u.port || !m) throw Error();
      raw=m[1];
    } catch { throw new InputError('Нужна ссылка на /players/ID с Dotabuff или OpenDota либо числовой ID.'); }
  }
  let n=BigInt(raw);
  if (n>=76561197960265728n) n-=76561197960265728n;
  if (n<=0n || n>=4294967295n) throw new InputError('Идентификатор аккаунта вне допустимого диапазона.');
  return Number(n);
}
const counts=(n,w)=>Number.isSafeInteger(+n) && Number.isSafeInteger(+w) &&
  n!==null && w!==null && n!=='' && w!=='' && n>=0 && w>=0 && +w<=+n;
const heroHistory=rows=>Object.fromEntries((Array.isArray(rows)?rows:[])
  .filter(r=>Number.isInteger(+r.hero_id)&&counts(r.games,r.win)&&r.games>0)
  .map(r=>[+r.hero_id,{n:+r.games,w:+r.win}]));

export function opendota({key,fetcher=fetch}={}) {
  const cache=new Map();
  async function api(path) {
    const url=new URL('https://api.opendota.com/api'+path);
    if (key) url.searchParams.set('api_key',key);
    const cached=cache.get(path);
    if (cached && Date.now()-cached.at<30*60*1000) return cached.data;
    let data;
    try {
      const r=await fetcher(url,{redirect:'error',headers:{Accept:'application/json'},signal:AbortSignal.timeout(12000)});
      if (r.status===429) throw new InputError('OpenDota ограничил частоту запросов. Попробуйте позже.');
      if (r.status===404) throw new InputError('Профиль OpenDota не найден.');
      if (!r.ok) throw new Error('HTTP '+r.status);
      data=await r.json();
    } catch(error) {
      if (error instanceof InputError) throw error;
      throw new InputError('OpenDota сейчас не отвечает. Сохранённый профиль и ручной пул остаются доступны.');
    }
    if (cache.size>=120) cache.delete(cache.keys().next().value);
    cache.set(path,{data,at:Date.now()});
    return data;
  }
  return {
    async profile(input) {
      const id=accountId(input);
      const playerPath='/players/'+id;
      const [rows,info,allTime]=await Promise.all([api(playerPath+'/heroes?date='+months),
        api(playerPath).catch(()=>null),api(playerPath+'/heroes').catch(()=>null)]);
      if (!Array.isArray(rows)) throw new InputError('OpenDota вернул данные в неизвестном формате.');
      const heroes=heroHistory(rows), olderHeroes={};
      for (const [h,total] of Object.entries(heroHistory(allTime))) {
        const recent=heroes[h]??{n:0,w:0};
        const n=total.n-recent.n, w=total.w-recent.w;
        if (n>0 && counts(n,w)) olderHeroes[h]={n,w};
      }
      return {accountId:id,name:String(info?.profile?.personaname ?? 'OpenDota '+id).slice(0,80),
        rank:Number.isInteger(info?.rank_tier) ? info.rank_tier : null,
        source:'OpenDota',windowDays:months, fetchedAt:new Date().toISOString(),
        status:Object.keys(heroes).length||Object.keys(olderHeroes).length?'available':'no_public_data',
        heroes,olderHeroes};
    },
    async meta() {
      const rows=await api('/heroStats');
      if (!Array.isArray(rows) || !rows.length) throw new InputError('OpenDota не вернул статистику героев.');
      const byRank={all:{}};
      for (let r=1;r<=8;r++) byRank[r]={};
      for (const row of rows) for (const [rank,group] of Object.entries(byRank)) {
        const n=row[rank==='all'?'pub_pick':rank+'_pick'],w=row[rank==='all'?'pub_win':rank+'_win'];
        if (Number.isInteger(row.id) && counts(n,w) && n>0) group[row.id]=[+n,+w];
      }
      return {catalog:makeCatalog(rows),meta:{source:'OpenDota /heroStats',fetchedAt:new Date().toISOString(),byRank}};
    },
    async matchups(enemies, catalog) {
      const known=new Set(catalog.map(h=>h.id));
      const byHero={};
      const warnings=[];
      await Promise.all(enemies.map(async enemy=>{
        try {
          const rows=await api('/heroes/'+enemy+'/matchups');
          if (!Array.isArray(rows)) throw new Error('Unexpected format');
          for (const row of rows) {
            const h=+row.hero_id;
            if (!known.has(h) || !counts(row.games_played,row.wins) || row.games_played<25) continue;
            (byHero[h]??={})[enemy]={n:+row.games_played,w:+row.games_played-(+row.wins)};
          }
        } catch { warnings.push(enemy); }
      }));
      return {byHero,warnings};
    },
  };
}
