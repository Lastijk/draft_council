import {mkdirSync,writeFileSync} from 'node:fs';
const path='results/llm';
mkdirSync(path,{recursive:true});
const rows={};
for(const enemy of process.argv.includes('--roles')?[1,7,44,74,18,99]:[6,35]){
  const r=await fetch('https://api.opendota.com/api/heroes/'+enemy+'/matchups',{signal:AbortSignal.timeout(60000)});
  if(!r.ok)throw Error('HTTP '+r.status);
  rows[enemy]=await r.json();
  console.log(enemy,rows[enemy].length);
}
writeFileSync(path+(process.argv.includes('--roles')?'/holdout-roles.json':'/holdout.json'),JSON.stringify({time:new Date(),rows}),{flag:'wx'});
