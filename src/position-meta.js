import { readFileSync } from 'node:fs';

export function loadPositionMeta(file) {
  if (!file) return null;
  const data=JSON.parse(readFileSync(file,'utf8'));
  const valid=(condition)=>{if (!condition) throw new Error('Некорректный снимок POSITION_META_FILE');};
  const record=value=>value && typeof value==='object' && !Array.isArray(value);
  valid(record(data) && typeof data.source==='string' && data.source.trim() &&
    typeof data.patch==='string' && data.patch.trim() && typeof data.asOf==='string' &&
    Number.isFinite(Date.parse(data.asOf)) && record(data.byRank));
  for (const [rank,roles] of Object.entries(data.byRank)) {
    valid(/^(all|[1-8])$/.test(rank) && record(roles));
    for (const [role,heroes] of Object.entries(roles)) {
      valid(/^[1-5]$/.test(role) && record(heroes));
      for (const [id,counts] of Object.entries(heroes)) {
        valid(/^[1-9][0-9]*$/.test(id) && Array.isArray(counts) && counts.length===2);
        const [n,w]=counts;
        valid(Number.isSafeInteger(n) && Number.isSafeInteger(w) && n>0 && w>=0 && w<=n);
      }
    }
  }
  return data;
}
