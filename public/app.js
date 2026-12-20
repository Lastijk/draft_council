const $=(selector, parent=document)=>parent.querySelector(selector);
const $$=(selector,parent=document)=>[...parent.querySelectorAll(selector)];
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const round=(n,d=2)=>Number(n).toFixed(d).replace('.',',');
const date=(s,withTime=false)=>s ? new Date(s).toLocaleString('ru-RU',withTime ? {dateStyle:'short',timeStyle:'short'} : {dateStyle:'short'}) : '—';
const label={council:'Совет агентов',lab3:'Арбитраж · ЛР3',lab4:'Устойчивость · ЛР4',quality:'Максимум Q',fair:'С учётом уступок',control:'Контроль',exposed:'Без восстановления',protected:'С защитой',exact:'Полный перебор',bids:'Заявки',negotiation:'Переговоры',compare:'Сравнение'};
const ranks=['Рекрут','Страж','Рыцарь','Герой','Легенда','Властелин','Божество','Титан'];
const resultStatus={ready:'Состав найден',infeasible:'Ограничения несовместимы',not_found:'Состав не найден'};
const headers={discussion:'Реплика совета',
  package:'Предложенные замены',decision:'Решение арбитра',retry:'Повторный запрос',reserve:'Резерв по снимку',
  restore:'Замены восстановлены',reserved_pick:'Назначение без ответа агента',
  search:'Начало перебора',request:'Запрос заявки',bid:'Заявка',counter:'Условная уступка',
  award:'Предложено назначение',accept:'Назначение принято',reject:'Назначение отклонено',decline:'Нет новой заявки',
  conflict:'Конфликт заявки',result:'Итог',timeout:'Агент не ответил',bad_bid:'Заявка отклонена',
  fallback:'Повторный запрос по правилам',llm_error:'Модель не ответила корректно',
};
const workspace=$('#workspace'), dialog=$('#dialog');
let catalog, heroLookup={}, session, room, run, pickedMethod='bids', eventStep=-1, tab='draft', pending=false, refreshing=false;
let pickedOption=0;
let noticeTimer;
const owner=()=>room?.access==='owner';
const canEdit=id=>owner()||room?.access===id;
const canConfirm=id=>room?.access===id || owner()&&!room.members.includes(id);
const hero=id=>heroLookup[id]??{name:'Герой '+id,attr:'none'};
const nameOf=(id,board=room?.board)=>id==='coordinator' ? 'Координатор' : board?.players.find(p=>p.id===id)?.name??id??'';
const roleName=id=>catalog.positions.find(r=>r.id===id)?.short??'Позиция '+id;
function setCatalog(x){catalog=x;heroLookup=Object.fromEntries(x.heroes.map(h=>[h.id,h]));}
function badge(id,extra='') {
  const h=hero(id);
  const words=h.name.split(/[ -]+/);
  const initials=(words.length>1 ? words.slice(0,2).map(x=>x[0]).join('') : h.name.slice(0,2)).toUpperCase();
  return `<span class="heroBadge attr-${esc(h.attr)}" title="${esc(h.name+extra)}"><b>${esc(initials)}</b><span>${esc(h.name+extra)}</span></span>`;
}
const disabled = yes=>yes?'disabled':'';
const checked = yes=>yes?'checked':'';
const selected = yes=>yes?'selected':'';
const current=()=>run?.revision===room.revision;
const activeResult=()=>run?.results.find(x=>x.method===pickedMethod)??run?.results[0];
function notice(text,error=false) {
  clearTimeout(noticeTimer);
  const box=$('#notice');box.hidden=false;box.textContent=text;box.classList.toggle('error',error);
  noticeTimer=setTimeout(()=>box.hidden=true,error?12500:6500);
}
const savedRooms=()=>JSON.parse(localStorage.getItem('draft-council-owned')??'[]');
function saveSession(s,remember=false) {
  session=s;
  sessionStorage.setItem('draft-council-session',JSON.stringify(s));
  if (remember) localStorage.setItem('draft-council-owned',JSON.stringify([s,...savedRooms().filter(r=>r.id!==s.id)].slice(0,24)));
  history.replaceState(null,'','/?room='+s.id);
}
async function api(path,method='GET',body) {
  const headers={};
  if (session) headers.Authorization='Bearer '+session.token;
  if (body) headers['Content-Type']='application/json';
  const res=await fetch('/api/'+path,{method,headers,body:body?JSON.stringify(body):undefined});
  if (!res.ok) {
    const data=await res.json().catch(()=>({}));
    throw Object.assign(new Error(data.error||'Ошибка соединения с сервером.'),{status:res.status});
  }
  return res.json();
}
const roomPath=(suffix='')=>'rooms/'+room.id+(suffix?'/'+suffix:'');
function installRun(value) {
  run=value;
  pickedMethod=run?.settings.method==='council'?'council':(run?.results.find(r=>['fair','protected','exact'].includes(r.method)&&r.status==='ready')??
    run?.results.find(r=>r.status==='ready')??run?.results[0])?.method??'exact';
  pickedOption=0;
  eventStep=-1;
}
async function refresh(repaint=true) {
  if (!session || refreshing) return;
  refreshing=true;
  try {
    const id=session.id,previous=room;
    const next=await api('rooms/'+id);
    if (id!==session?.id) return;
    room=next;
    if(repaint&&tab==='council'&&!councilBusy&&previous?.summaries[0]?.id!==next.summaries[0]?.id&&next.summaries[0]?.settings.method==='council'){
      const latest=await api(roomPath('runs/'+next.summaries[0].id));
      if(id===room.id)installRun(latest);
    }
    if (repaint && (!previous || previous.revision!==room.revision ||
       previous.summaries[0]?.id!==room.summaries[0]?.id)) {
      if (!dialog.open) render();
    }
  } finally { refreshing=false; }
}
async function mutate(action,method,data) {
  try {
    const next=await api(roomPath(action),method,{...data,revision:room.revision});
    if (next.board) {room=next;render();}
    return next;
  } catch(e) {
    if (e.status===409) await refresh().catch(()=>{});
    throw e;
  }
}
async function createRoom(board,scenario) {
  const opened=await api('rooms','POST',{board,scenario});
  note='';liveCouncil=null;room=opened;
  saveSession({id:opened.id,token:opened.token},true);
  installRun(null);
  tab='draft';
  render();
}
async function requestRun(settings) {
  if (pending) return;
  pending=true;render();
  try {
    const id=room.id;
    const value=await api(roomPath('runs'),'POST',{...settings,revision:room.revision});
    if (room.id!==id) return;
    installRun(value);
    await refresh(false);
    if (!current()) notice('Доска изменилась во время расчёта. Результат доступен в истории.');
  } catch(e) { notice(e.message,true); }
  finally { pending=false;render(); }
}
function heading(title,sub='',action='') {
  return `<div class="sectionHead"><div><h2>${esc(title)}</h2>${sub?`<p class="sub">${esc(sub)}</p>`:''}</div>${action}</div>`;
}
function strip(kind,title,limit,list) {
  const ids=list.map(p=>typeof p==='number'?p:p.hero);
  const additions=list.map(p=>typeof p==='number'?'':p.role?' · '+p.role:'');
  return `<div class="strip ${kind}">
    <div class="label">${title}<small>${ids.length} / ${limit}</small></div>
    <div class="chips">${ids.map((x,i)=>badge(x,additions[i])).join('')||'<span class="emptyChip">Нет героев</span>'}</div>
    ${owner()?`<button class="iconButton" data-action="picks" data-kind="${kind}" aria-label="Изменить: ${title}">＋</button>`:'<span></span>'}
    </div>`;
}
function profilePanel() {
  return `<section class="panel">
    ${heading('Агенты игроков',room.board.players.length+' из 5 профилей',
      owner()?'<button class="button small" data-action="add-player" '+disabled(room.board.players.length+room.board.allies.length>=5)+'>+ Игрок</button>':'')}
    <div class="agentList">${room.board.players.map((p,i)=>{
      const profile=p.profile;
      const connected=profile?.status==='available';
      return `<div class="agentRow">
        <span class="roleNumber">${p.preferred}</span>
        <div><div class="agentName">${esc(p.name)}</div><small>${esc(roleName(p.preferred))}${p.locked?' · закреплён':''}</small></div>
        <div class="chips">${p.pool.slice(0,4).map(h=>badge(h)).join('')}${p.pool.length>4?`<span class="sub">+${p.pool.length-4}</span>`:''}${p.pool.length?'':'<span class="sub">Весь каталог</span>'}</div>
        <div class="sourceTag ${connected?'connected':''}">${connected?'● OpenDota':'Ручной пул'}<small>${esc(profile?.status==='no_public_data'?'Нет матчей':connected?'за '+profile.windowDays+' дней':room.members.includes(p.id)?'Есть приглашение':'Профиль '+(i+1))}</small></div>
        <div class="rightActions">${canEdit(p.id)?`<button class="button small secondary" data-action="player" data-id="${p.id}">Профиль</button>`:''}</div>
      </div>`;
    }).join('')}</div>
  </section>`;
}
function recommendations() {
  const result=activeResult();
  if (pending) return `<section class="panel scorePanel">${heading('Оценка состава')}<div class="emptyResult">Агенты подбирают варианты…</div></section>`;
  if (!result) return `<section class="panel scorePanel">${heading('Оценка состава')}<div class="emptyResult"><strong>Запустите подбор</strong><p class="sub">Здесь появятся состав, оценка Q и причины выбора.</p></div></section>`;
  const variants=result.plan ? [result.plan,...(result.alternatives??[])] : [];
  const plan=variants[pickedOption]??variants[0],lastest=current();
  const Q=plan?.score;
  const board=run.snapshot;
  const source=run.data.positionSource;
  const rankLabel=value=>ranks[Number(value)-1]??'все ранги';
  const gap=run.results.find(x=>x.method==='exact')?.plan?.score.Q;
  return `<section class="panel scorePanel">
     ${heading('Оценка состава','',`<span class="status ${lastest && plan?'':'warn'}">${lastest ? resultStatus[result.status] : 'Версия '+run.revision+' · история'}</span>`)}
     <div class="resultTabs">${run.results.map(x=>`<button class="pill ${x.method===result.method?'active':''}" data-action="method" data-id="${x.method}">${label[x.method]}</button>`).join('')}</div>
     ${variants.length>1?`<div class="resultTabs" aria-label="Варианты состава">${variants.map((x,i)=>`<button class="pill ${i===pickedOption?'active':''}" aria-pressed="${i===pickedOption}" data-action="variant" data-id="${i}">Вариант ${i+1} · ${round(x.score.Q,3)}</button>`).join('')}</div>`:''}
     ${result.metrics.variants!==undefined&&variants.length&&variants.length<3?`<p class="caption">Доступно вариантов: ${variants.length} из 3 при заданных ограничениях и полученных заявках.</p>`:''}
     ${plan?`<div class="scoreBox"><div class="score">${round(Q.Q,3)}</div><p class="sub">Балл состава Q${Number.isFinite(gap)&&result.method!=='exact'?'<br>Отставание от эталона '+round(Math.max(0,gap-Q.Q),3):''}</p></div>
     ${plan.maxLoss!=null?`<p class="caption">Максимальная уступка ${round(plan.maxLoss,4)} · ${result.metrics.weight?'Q − 0,25 × уступка':'Q'} = ${round(plan.objective,4)}</p>
     <p class="caption">${plan.concessions.map(x=>esc(nameOf(x.player,board))+' −'+round(x.loss,3)).join(' · ')}</p>`:''}
     ${result.trace.some(e=>e.type==='reserve')?'<p class="status warn">Расчёт по снимку. Недоступный агент не подтвердил назначение.</p>':''}
     <div class="resultRows">${[...plan.picks].sort((a,b)=>a.role-b.role).map(x=>`<div class="resultRow">
       <strong class="index">${x.role}</strong><strong title="${esc(nameOf(x.player,board))}">${esc(nameOf(x.player,board))}</strong>${badge(x.hero)}<span class="utility" title="Личная полезность">${round(x.personal.value)}</span>
       ${lastest&&canConfirm(x.player)&&!room.board.players.find(p=>p.id===x.player)?.locked?`<button class="iconButton" data-action="confirm" data-id="${x.player}" title="Закрепить ${esc(hero(x.hero).name)}" aria-label="Закрепить ${esc(hero(x.hero).name)}">✓</button>`:'<span></span>'}
       </div>`).join('')}</div>
     <div class="scoreLabels"><span>Мета ${round(Q.M)}</span><span>Синергия ${round(Q.S)}</span><span>Противодействие ${round(Q.K)}</span><span>Дефицит ${round(Q.D)}</span></div>
     ${result.method==='council'?`<div class="strategy"><strong>План игры</strong><p>${esc(plan.strategy||(result.metrics.protectedPick&&pickedOption===0?'Защита вернула рекомендацию арбитра.':'Капитан не дал пояснения. Смотрите оценки и заявки в журнале.'))}</p>${plan.risk?`<strong>Риск</strong><p>${esc(plan.risk)}</p>`:''}<small>Бонус заявок +${round(plan.bonus??0,3)}. Порядок может изменить капитан.</small></div>`:''}
     <details><summary>Почему этот состав</summary>
       <p>Средняя личная оценка ${round(Q.mean)}. Минимальная ${round(Q.minimum)}. ${run.data.inputs?.scoringVersion===3?'Вес личных оценок 35%, меты 30%, синергии 15% и противодействия 20%. Дефицит функций вычитается отдельно.':run.data.inputs?.scoringVersion===2?'Вес личных оценок 40%, меты 30%, синергии и противодействия по 15%. Дефицит функций вычитается отдельно.':''}</p>
       <p>Снимок OpenDota ${date(run.data.metaAt)} · ${rankLabel(run.data.rank)}.${run.data.requestedRank && run.data.requestedRank!==run.data.rank?' Для ранга «'+rankLabel(run.data.requestedRank)+'» нет выборки OpenDota.' : ''} Есть данные для ${Q.coverage.meta} из ${Q.coverage.heroes} героев. Синергия: ${Q.coverage.synergy} экспертных пар и ${Q.coverage.tagsSynergy??0} пар по игровым функциям из ${Q.coverage.synergyTotal}. Противодействие: ${Q.coverage.opponent} из ${Q.coverage.opponentTotal} пар с основанием, из них OpenDota — ${Q.coverage.opponentLive}.</p>
       ${source?`<p>Мета по позициям · ${esc(source.source)} · ${esc(source.patch)} · ${date(source.asOf)} · ${rankLabel(source.rank)}.</p>`:''}
       <p>${Q.missing.length?'Не покрыты функции: '+Q.missing.map(k=>esc(catalog.functions[k])).join(', '):'Все заданные функции покрыты.'}</p>
       ${plan.picks.map(x=>{
         const c=(plan.concessions??result.concessions).find(y=>y.player===x.player);
         const p=x.personal, role=x.roleMeta;
         return `<p><strong>${esc(nameOf(x.player,board))} · ${esc(hero(x.hero).name)} · ${esc(roleName(x.role))}</strong><br>
           ${p.matches===null?'Нет недавних матчей.':p.wins+' побед из '+p.matches+' недавних матчей.'}
           ${p.olderMatches?' Старые матчи: '+p.olderWins+' побед из '+p.olderMatches+'.':''}
           ${p.matches!==null||p.olderMatches?' Сглаженный винрейт '+round(p.win*100,1)+'% · ориентир '+round(p.baseline*100,1)+'%.':''}
           ${x.metaScore===undefined?'':' Мета '+round(x.metaScore*100,0)+'/100 · '+(x.matchupCount?'матчапы '+round(x.matchupScore*100,0)+'/100':'нет данных по матчапам')+'.'}
           ${role?.stats?' По позиции '+role.stats.matches+' матчей в выборке.':role?' Основание меты: общие данные и справочник позиций.':''}
           ${role?.kind==='secondary'?' Дополнительная позиция героя.':role?.kind==='unlisted'?' Позиция отсутствует в справочнике.':''}
           ${c?.loss>0.0005?' Уступка '+round(c.loss,3)+'.':''}</p>`;
       }).join('')}
       <p class="caption">Сверить мету по позиции · <a href="https://www.dotabuff.com/heroes/" target="_blank" rel="noopener noreferrer">Dotabuff</a> · <a href="https://dota2protracker.com/meta" target="_blank" rel="noopener noreferrer">Dota2ProTracker</a></p>
     </details>`:`<div class="emptyResult"><strong>${resultStatus[result.status]}</strong><p class="sub">${result.status==='not_found'?'Текущий способ не нашёл состав в пределах кандидатов и раундов.':'Проверьте разрешённые позиции, пулы и баны.'}</p></div>`}
     <div class="metricGrid">
       <div class="metric"><b>${result.metrics.rounds}</b><span>раунды</span></div>
       <div class="metric"><b>${result.metrics.messages}</b><span>сообщения</span></div>
       <div class="metric"><b>${result.metrics.elapsedMs>=1000?round(result.metrics.elapsedMs/1000,1)+' с':round(result.metrics.elapsedMs,1)+' мс'}</b><span>расчёт</span></div>
     </div>
     ${run.data.unavailableMatchups?.length?`<p class="caption">OpenDota не вернул матчи против ${run.data.unavailableMatchups.map(id=>esc(hero(id).name)).join(', ')}. Использована доступная оценка.</p>`:''}
     <div class="dataRow"><span class="caption out">Снимок драфта v${run.revision}</span><button class="button small" data-action="trace">Журнал агентов →</button></div>
   </section>`;
}
function draft() {
  return `<div class="layout"><div class="stack">
    <section class="panel">
      ${heading('Пики и баны','',owner()?'<button class="button small" data-action="settings">Настройки</button>':'')}
      <div class="teamBoard">${strip('ally','Союзники',5,[...room.board.allies,...room.board.players.flatMap(p=>p.locked?[p.locked]:[])])}${strip('enemy','Соперники',5,room.board.enemies)}${strip('bans','Баны',24,room.board.bans)}</div>
    </section>
    ${profilePanel()}
  </div><div class="stack">
    ${recommendations()}
    <section class="panel">
      ${heading('Запрос команды','',owner()?'<button class="button small" data-action="settings">Изменить</button>':'')}
      <div class="requirements">${room.board.required.map(k=>`<span class="tag">${esc(catalog.functions[k])}</span>`).join('')||'<span class="caption">Функции не заданы</span>'}</div>
      <div class="dataRow"><span class="caption out">Снимок OpenDota · ${date(catalog.provider.metaAt)}</span>${owner()?'<button class="button ghost small" data-action="meta">Обновить</button>':''}</div>
    </section>
  </div></div>`;
}
function eventText(e) {
  const board=run.snapshot;
  if(e.type==='discussion')return {actors:speaker(e.from,board),hint:e.message};
  const actors=e.to ? nameOf(e.from,board)+' → '+nameOf(e.to,board) : e.player?nameOf(e.player,board):nameOf(e.from,board);
  const h=e.pick ? hero(e.pick.hero).name+' · позиция '+e.pick.role : '';
  const hint=e.type==='decline'&&e.player?'Пустой список после проверки ограничений':e.type==='decision'?'Вариант '+(e.option+1)+' · Q '+round(e.score,4)+' · уступка '+round(e.maxLoss,4)+' · итог '+round(e.objective,4):
    e.type==='package'?(e.reserve?'По снимку · ':'')+(e.options.map(x=>hero(x.hero).name+' ('+x.role+') −'+round(x.loss,3)+(x.need?' · '+catalog.functions[x.need]:'')).join(', ')||'Пустой список'):
    e.type==='restore'?'Возвращено пар: '+e.count:
    e.type==='reserve'?'Повторный запрос остался без ответа. Использован снимок предпочтений.':
    e.type==='bid'&&e.reserve?'По снимку · '+h:
    e.type==='bad_bid'&&e.reason==='inflated'?'Получено '+round(e.received.value,3)+' вместо '+round(e.expected.value,3):
    e.type==='result'?resultStatus[e.status]+(e.variants!==undefined?' · вариантов '+e.variants:''):
    e.type==='request' && e.alternatives?'Запрос оставшихся вариантов': e.type==='bad_bid'?
    (e.reason==='stale'?'Версия '+e.receivedRevision+' вместо '+e.revision:'Недопустимая пара герой/позиция'):
    e.type==='conflict' ? e.players.map(p=>nameOf(p,board)).join(' / ')+(e.sameHero?' · '+hero(e.pick.hero).name:'')+(e.sameRole?' · позиция '+e.pick.role:'') :
    e.option!==undefined?'Вариант '+(e.option+1)+' · '+h:h;
  return {actors,hint};
}
function network() {
  const result=activeResult();
  const event=result?.trace[eventStep];
  const board=run?.snapshot??room.board;
  const hot=id=>event&&(event.from===id||event.to===id||event.player===id||event.players?.includes(id))?'active':'';
  return `<div class="layout"><div class="stack">
     <section class="panel">${heading('Сеть агентов',run?'Драфт v'+run.revision:'Текущая комната')}
       <div class="graph"><div class="coordinator ${hot('coordinator')}">Координатор</div>
         <div class="graphPlayers">${board.players.map(x=>`<div class="graphBranch"><span class="graphEdge ${hot(x.id)}" aria-hidden="true">↕</span><div class="graphPlayer ${hot(x.id)}">${esc(x.name)}<small>Позиции ${x.roles.join(', ')}</small></div></div>`).join('')}</div>
       </div>
       ${event?`<div class="detailEvent"><strong>${esc(headers[event.type])}</strong><br>${esc(eventText(event).actors)} · раунд ${event.round}<br>${esc(eventText(event).hint)}${event.condition?`<br>Уступка при условии выбора ${esc(hero(event.condition.hero).name)}${event.condition.maxLoss===null?'':' и потери не более '+round(event.condition.maxLoss,3)}${event.condition.need?' · нужна функция «'+esc(catalog.functions[event.condition.need])+'»':''}`:''}${event.reason&&event.type!=='bad_bid'?'<br>'+esc(event.reason):''}</div>`:''}
       <div class="rightActions">
         <button class="button small" data-action="step" data-dir="-1" ${disabled(!result||eventStep<=0)}>← Назад</button>
         <button class="button small" data-action="step" data-dir="1" ${disabled(!result||eventStep>=result.trace.length-1)}>Следующий шаг →</button>
         ${result?`<span class="caption">${Math.max(0,eventStep+1)} / ${result.trace.length}</span>`:''}
       </div>
     </section>${recommendations()}</div>
     <section class="panel">${heading('Журнал сообщений',result?label[result.method]:'Запустите оценку драфта')}
       <div class="timeline">${(result?.trace??[]).map((e,i)=>`<button class="event ${eventStep===i?'active':''}" data-action="event" data-index="${i}">
        <span class="ordinal">#${String(e.seq).padStart(2,'0')}</span><span><strong>${esc(headers[e.type])}</strong><small>${esc(eventText(e).actors)}${eventText(e).hint?' · '+esc(eventText(e).hint):''}</small></span><span class="tag">R${e.round}</span></button>`).join('')}</div>
     </section></div>`;
}
function historyView() {
  return `<div class="layout"><div class="stack"><section class="panel">
    ${heading('Прогоны комнаты','',room.summaries.length?'<button class="button small" data-action="csv">Скачать CSV</button>':'')}
    <div class="historyList">${room.summaries.map(x=>`<button class="historyItem" data-action="history" data-id="${x.id}">
      <span><strong>${esc(label[x.settings.method])}</strong><br><small class="sub">${date(x.startedAt,true)} · v${x.revision}</small></span><span class="tag">${x.results.filter(r=>r.status==='ready').length} / ${x.results.length} составов</span>
    </button>`).join('')||'<p class="sub">В этой комнате ещё не запускали подбор.</p>'}</div>
  </section>
  ${run?`<section class="panel">${heading('Сравнение способов','Снимок драфта v'+run.revision,'<button class="button small" data-action="json">Скачать JSON</button>')}
    <div class="compareWrap"><table class="compare"><thead><tr><th>Способ</th><th>Статус</th><th>Q</th><th>Время</th><th>Сообщения</th><th>Раунды</th></tr></thead><tbody>
    ${run.results.map(x=>`<tr><td>${label[x.method]}</td><td>${resultStatus[x.status]}</td><td>${x.plan?round(x.plan.score.Q,3):'—'}</td><td>${round(x.metrics.elapsedMs,1)} мс</td><td>${x.metrics.messages}</td><td>${x.metrics.rounds}</td></tr>`).join('')}
    </tbody></table></div></section>`:''}</div><div class="stack">${recommendations()}</div></div>`;
}
const failures={none:'Без сбоя',silence:'Пропущен первый ответ',offline:'Агент недоступен',stale:'Устаревшая версия',invalid:'Неизвестная пара',inflated:'Завышение оценки',withhold:'Скрыты замены'};
let trialFault='offline', trialPlayer='';
function labs(){
  const study=run?.settings.method;
  const show=['lab3','lab4'].includes(study);
  const number=v=>v==null?'—':round(v,4);
  const signature=r=>JSON.stringify(r.plan?[r.plan,...r.alternatives].map(p=>p.picks.map(x=>x.key)):[]);
  const [a,b,c]=run?.results??[];
  const noAlternatives=show && c && run.settings.fault==='withhold' && run.data.candidateSets[run.settings.faultPlayer].length<=1;
  const summary=!show?'':!a.plan?'В контрольном режиме нет решения. Проверьте доступные роли, пулы и пороги игроков.':
    noAlternatives?'У выбранного агента нет замен, которые можно скрыть. Выберите другого игрока.':
    c?[b,c].map(r=>label[r.method]+': '+(!r.plan?'нет решения':signature(a)===signature(r)?'все варианты совпали с контролем':'выдача изменилась')).join(' · '):
    'Снижение максимальной уступки на '+number(a.metrics.maxLoss-b.metrics.maxLoss)+' при потере Q '+number(a.plan.score.Q-b.plan.score.Q)+'.';
  return `<div class="stack">
    <section class="panel">${heading('Эксперименты','Текущая доска · v'+room.revision+' · без сетевых запросов к статистике','<button class="button small" data-action="samples">Сценарии</button>')}
    <div class="fields2 studies"><div><h3>ЛР3 · Разрешение конфликта</h3>
    <p class="sub">Сравните максимум Q с арбитражем. Арбитр вычитает из Q четверть самой большой личной потери. Потеря — разница между лучшей оценкой игрока и оценкой назначенной пары.</p>
    <p class="caption">Для примера откройте «Цена уступки» в сценариях.</p>
    <button class="button primary" data-action="study" data-id="lab3" ${disabled(pending)}>Сравнить решения</button></div>
    <div><h3>ЛР4 · Устойчивость</h3><p class="sub">Один и тот же арбитраж в трёх условиях. Сравните с контролем все варианты и их порядок.</p>
    <div class="fields2"><label class="field"><span>Сбой</span><select id="trialFault">${Object.entries(failures).map(([id,title])=>`<option value="${id}" ${trialFault===id?'selected':''}>${title}</option>`).join('')}</select></label>
    <label class="field"><span>Агент</span><select id="trialPlayer">${room.board.players.map(p=>`<option value="${esc(p.id)}" ${trialPlayer===p.id?'selected':''}>${esc(p.name)}</option>`).join('')}</select></label></div>
    <button class="button primary" data-action="study" data-id="lab4" ${disabled(pending)}>Проверить защиту</button></div></div></section>
    ${show?`<section class="panel">${heading(label[study],(current()?'Доска':'История')+' v'+run.revision+(c?' · '+failures[run.settings.fault]+' · '+nameOf(run.settings.faultPlayer,run.snapshot):''),'<button class="button small" data-action="json">Скачать JSON</button>')}
    <div class="compareWrap"><table class="compare"><thead><tr><th>Режим</th><th>Варианты</th><th>Q</th><th>Мин. оценка</th><th>Макс. уступка</th><th>Конфликты</th><th>Сообщения</th><th>Восстановления</th></tr></thead>
    <tbody>${run.results.map(r=>`<tr><td><button class="pill ${r.method===pickedMethod?'active':''}" data-action="method" data-id="${r.method}">${label[r.method]}</button></td><td>${r.metrics.variants}</td><td>${number(r.plan?.score.Q)}</td><td>${number(r.metrics.minimum)}</td><td>${number(r.metrics.maxLoss)}</td><td>${r.metrics.conflicts}</td><td>${r.metrics.messages}</td><td>${r.metrics.fallbacks}</td></tr>`).join('')}</tbody></table></div>
    <p>${summary}</p><button class="button small" data-action="trace">Журнал · ${label[pickedMethod]} →</button></section>${recommendations()}`:''}</div>`;
}
workspace.addEventListener('change',e=>{
  if(e.target.id==='trialFault') trialFault=e.target.value;
  if(e.target.id==='trialPlayer') trialPlayer=e.target.value;
});

let protectCouncil=false,liveCouncil=null, councilBusy=false, note='',polling=false;
function speaker(id,board){
  if(id==='captain')return 'Капитан';
  if(id==='analyst')return 'Аналитик';
  if(id==='coach')return 'Вы / команда';
  const p=board.players[Number(id.slice(4))-1];
  return p?[...new Set([roleName(p.preferred),p.name])].join(' / '):'Игрок';
}
function thread(events,board){
  return events.map(e=>`<article class="speech" data-source="${esc(e.model)}">
    <strong>${esc(speaker(e.from,board))}</strong><small>${esc(({error:'Сбой',rules:'По правилам',user:'Пожелание'})[e.model]??e.model)}</small>
    <p>${esc(e.message)}</p>${e.picks?.length?`<b>${e.picks.map(esc).join(' / ')}</b>`:''}</article>`).join('');
}
function councilView(){
  const previous=run?.settings.method==='council'?run.results[0]:null;
  const running=!!liveCouncil||councilBusy;
  const board=running?room.board:previous?run.snapshot:room.board;
  const events=liveCouncil?.events??(running?[]:previous?.trace??[]);
  const m=previous?.metrics;
  const summary=running?(liveCouncil?.stage??'Подключение к Kilo…'):!m?'Обсуждение ещё не началось':
    !m.requests?'Нет допустимого состава':!m.responses?'API недоступен. Показан расчёт по правилам.':
    `Ответы модели ${m.responses} из ${m.requests} / ${m.tokens} токенов${m.errors?' / часть заявок по правилам':''}`;
  return `<div class="council">
    <section class="roster"><h2>Состав</h2>
      ${room.board.players.map(p=>`<button data-action="player" data-id="${esc(p.id)}" ${disabled(!canEdit(p.id)||running)}>
        <span>${p.preferred}</span><strong>${esc(p.name)}</strong><small>${esc(p.wish||'Задать пожелание')}</small></button>`).join('')}
      <h3>Соперники</h3><div class="opponents">${room.board.enemies.map(id=>badge(id)).join('')||'Пики неизвестны'}</div>
      <button class="button small" data-action="back-board">Изменить драфт</button>
    </section>
    <section class="conversation">
      <header><h2>Переговоры</h2><p class="caption">${esc(summary)}</p></header>
      <div class="thread" role="log" aria-live="polite">${thread(events,board)||`<div class="quiet"><h3>${running?'Аналитик изучает пики…':'Как хотите сыграть?'}</h3>
      <p>${running?'Здесь появятся ответы агентов.':'Задайте общий план ниже. У каждого игрока можно отдельно указать любимых героев и стиль игры.'}</p></div>`}</div>
      ${owner()?`<div class="composer"><label class="checkline"><input id="protect-council" type="checkbox" ${checked(protectCouncil)} ${disabled(running)}>ЛР4. Ограничить потерю F до 0,015</label><textarea id="coach-note" maxlength="500" rows="2" aria-label="План команды" placeholder="Например, хотим давить с первых минут и быстро снести вышки">${esc(note)}</textarea>
      <div>${running?'<button class="button small" data-action="cancel-council">Остановить</button>':''}
      <button class="button primary" data-action="dispatch" ${disabled((pending&&!running)||liveCouncil?.stage==='Решение капитана')}>${running?'Уточнить план':previous?'Обсудить заново':'Обсудить драфт'}</button></div>
      <small>Бесплатный Kilo получит пики, оценки и текст пожеланий. Не вводите личные данные. Текст виден всей комнате.</small></div>`:'<p>Обсуждение запускает владелец комнаты.</p>'}
    </section>
    <div class="outcome">${previous&&!running?recommendations():`<h2>Решение капитана</h2><p class="sub">${running?'Капитан ждёт заявки игроков.':'После переговоров здесь появятся до трёх составов с планом игры и рисками.'}</p>
    <h3>Заявки по позициям</h3>${board.players.map((p,i)=>`<div class="bidline"><span>${esc(roleName(p.preferred))}</span><strong>${esc(events.findLast(e=>e.from==='seat'+(i+1)&&e.picks?.length)?.picks[0]??'—')}</strong></div>`).join('')}`}</div>
  </div>`;
}
workspace.addEventListener('input',e=>{if(e.target.id==='coach-note')note=e.target.value;if(e.target.id==='protect-council')protectCouncil=e.target.checked;});
async function updateCouncil(){
  if(!room||polling||tab!=='council')return;
  const id=room.id;
  polling=true;
  try{
    const live=await api(roomPath('council'));
    if(room.id!==id||tab!=='council')return;
    if(liveCouncil&&!live&&!councilBusy){
      await refresh(false);
      const entry=room.summaries.find(s=>s.settings.method==='council');
      if(entry&&entry.id!==run?.id)installRun(await api(roomPath('runs/'+entry.id)));
    }
    if(liveCouncil?.stage!==live?.stage||liveCouncil?.events.length!==live?.events.length){
      liveCouncil=live;render();
    }
  }catch{notice('Нет соединения с комнатой.',true);}
  finally{polling=false;}
}
setInterval(updateCouncil,1200);
async function dispatch(){
  if(liveCouncil||councilBusy){
    await mutate('council','POST',{note});note='';render();await updateCouncil();return;
  }
  if(pending)return;
  const message=note;note='';councilBusy=true;
  try{await requestRun({method:'council',note:message,live:false,protect:protectCouncil});}
  finally{councilBusy=false;liveCouncil=null;render();}
}

function render() {
  if (!room) return;
  $('#loading').hidden=true;
  workspace.hidden=false;
  $('#room-label').textContent='Комната '+room.id.slice(0,6).toUpperCase()+' · v'+room.revision+(owner()?'':' · участник');
  $('#start-run').disabled=pending;
  $('#start-run').textContent=pending?'Расчёт…':'▶  Оценить драфт';
  $$('.tabs button').forEach(b=>b.classList.toggle('active',b.dataset.tab===tab));
  const focused=document.activeElement?.id==='coach-note';
  const cursor=focused?[$('#coach-note').selectionStart,$('#coach-note').selectionEnd]:null;
  const oldThread=$('.thread');
  const pin=!oldThread||oldThread.scrollHeight-oldThread.scrollTop-oldThread.clientHeight<50;
  $('.intro').hidden=tab==='council';
  $('.tabs').classList.toggle('council-open',tab==='council');
  const oldTimeline=$('.timeline')?.scrollTop??0;
  workspace.innerHTML=tab==='draft'?draft():tab==='agents'?network():tab==='labs'?labs():tab==='council'?councilView():historyView();
  if($('.thread'))$('.thread').scrollTop=pin?$('.thread').scrollHeight:oldThread.scrollTop;
  if(focused&&$('#coach-note')){$('#coach-note').focus({preventScroll:true});$('#coach-note').setSelectionRange(...cursor);}
  if ($('.timeline')) {
    $('.timeline').scrollTop=oldTimeline;
    if (eventStep>=0) $('.event.active')?.scrollIntoView({block:'nearest'});
  }
}
function modal(title,body,buttons='') {
  if (dialog.open) dialog.close();
  dialog.innerHTML=`<div class="dhead"><h2 id="dialog-title">${esc(title)}</h2><button class="iconButton" data-close aria-label="Закрыть">×</button></div>
  <div class="dbody">${body}<p class="dialogError" role="alert" hidden></p></div>${buttons?`<div class="dfoot">${buttons}</div>`:''}`;
  $('[data-close]',dialog).onclick=()=>dialog.close();
  dialog.showModal();
}
function dialogError(e) { const box=$('.dialogError',dialog); if (box) {box.hidden=false;box.textContent=e.message;} else notice(e.message,true); }
const saveBtn='<button class="button primary" data-save>Сохранить</button>';
function commit(action,fn) {
  $(action,dialog).onclick=async ev=>{
    ev.currentTarget.disabled=true;
    try{await fn();}catch(e){dialogError(e);}
    finally{if(ev.target.isConnected)ev.target.disabled=false;}
  };
}
function roleOptions(value,none=false) {
  return (none?'<option value="">Позиция неизвестна</option>':'')+
    catalog.positions.map(r=>`<option value="${r.id}" ${selected(r.id===value)}>${r.id} · ${esc(r.short)}</option>`).join('');
}
function lookup(container,search,callback,selectedIds=()=>[]) {
  function update(){
    const q=search.value.trim().toLowerCase();
    container.innerHTML=catalog.heroes.filter(h=>!q||h.name.toLowerCase().includes(q)).map(h=>
      `<button class="${selectedIds().includes(h.id)?'selected':''}" data-hero="${h.id}" aria-label="${esc(h.name)}">${badge(h.id)}</button>`).join('')||'<p class="sub">Герои не найдены</p>';
  }
  container.onclick=ev=>{
    const b=ev.target.closest('[data-hero]');
    if(b){ callback(+b.dataset.hero); update(); }
  };
  search.oninput=update;update();
  return update;
}
function download(name,data,type='application/json') {
  const url=URL.createObjectURL(new Blob([data],{type}));
  const a=document.createElement('a');a.href=url;a.download=name;a.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function editPicks(kind) {
  const openedRevision=room.revision;
  const key=kind==='ally'?'allies':kind==='enemy'?'enemies':'bans';
  const title={allies:'Союзные пики',enemies:'Пики соперников',bans:'Баны'}[key];
  const entries=structuredClone(room.board[key]);
  const isAlly=key==='allies';
  const idOf=p=>isAlly?p.hero:p;
  const limit=isAlly?5-room.board.players.length:key==='bans'?24:5;
  modal(title,`
    <p class="caption">${isAlly?'Здесь можно указать героев союзников без своего профиля в комнате. Подтверждённые назначения меняются в профиле игрока.':'Нажмите на героя в каталоге, чтобы добавить или убрать его.'}</p>
    <div id="picked-list" class="poolList"></div>
    <label class="field"><span>Поиск героя</span><input id="hero-search" type="search" placeholder="Имя героя"></label>
    <div class="hero-picker"></div>`,saveBtn);
  const list=$('#picked-list');
  function redraw() {
    list.innerHTML=entries.map((p,i)=>`<div class="poolRow">${badge(idOf(p))}
      ${isAlly?`<select aria-label="Позиция ${esc(hero(p.hero).name)}" data-role="${i}">${roleOptions(p.role,true)}</select>`:'<span></span>'}
      <button class="iconButton" data-rm="${i}" aria-label="Убрать ${esc(hero(idOf(p)).name)}">×</button></div>`).join('');
  }
  const update=lookup($('.hero-picker',dialog),$('#hero-search'),id=>{
    const idx=entries.findIndex(x=>idOf(x)===id);
    if (idx!==-1) entries.splice(idx,1);
    else if (entries.length>=limit) return dialogError(new Error('В этом списке достигнут лимит '+limit+'.'));
    else entries.push(isAlly?{hero:id,role:null}:id);
    $('.dialogError',dialog).hidden=true;redraw();
  },()=>entries.map(idOf));
  list.onchange=e=>{if(e.target.matches('[data-role]'))entries[e.target.dataset.role].role=Number(e.target.value)||null;};
  list.onclick=e=>{
    const b=e.target.closest('[data-rm]');if(!b)return;
    entries.splice(+b.dataset.rm,1);redraw();update();
  };
  redraw();
  commit('[data-save]',async()=>{
    if (openedRevision!==room.revision) throw new Error('Доска изменилась. Откройте список пиков заново.');
    await mutate('board','PUT',{board:{...room.board,[key]:entries}});dialog.close();
  });
}

function draftPlayer(preset) {
  const ex=preset?.id?room.board.players.find(x=>x.id===preset.id):null;
  const role=[1,2,3,4,5].find(r=>!room.board.players.some(p=>p.preferred===r))??1;
  const player=structuredClone(ex??{id:'p'+Array.from(crypto.getRandomValues(new Uint8Array(8)),n=>n.toString(16).padStart(2,'0')).join(''),
    name:'Игрок '+(room.board.players.length+1),preferred:role,roles:[role],pool:[],comfort:{},floor:null,locked:null});
  const pool=player.pool;
  let clearProfile=false;
  const profile=ex?.profile;
  const profileAvailable=profile?.status==='available';
  modal(ex?'Профиль игрока':'Добавить игрока',`
    <div class="fields2"><label class="field"><span>Имя в комнате</span><input id="profile-name" maxlength="40" value="${esc(player.name)}"></label>
    <label class="field"><span>Желаемая позиция</span><select id="preferred">${roleOptions(player.preferred)}</select></label></div>
    <label class="field"><span>Пожелания для совета агентов</span><textarea id="wish" rows="2" maxlength="350" placeholder="Например, хочу активного мидера с контролем">${esc(player.wish)}</textarea></label>
    <div class="field"><span>Допустимые позиции</span><div class="chips">${catalog.positions.map(r=>`<label class="checkline"><input type="checkbox" value="${r.id}" data-role-option ${checked(player.roles.includes(r.id))}>${r.id} · ${esc(r.short)}</label>`).join('')}</div></div>
    <div class="fields2"><label class="field"><span>Минимальная личная оценка</span><input id="floor" type="number" min="0" max="1" step="0.01" value="${player.floor??''}" placeholder="Без ограничения"></label>
    <label class="field"><span>При уступке в переговорах нужна функция</span><select id="trade-need"><option value="">Без условия</option>
      ${Object.entries(catalog.functions).map(([id,n])=>`<option value="${id}" ${selected(player.tradeNeed===id)}>${esc(n)}</option>`).join('')}</select></label></div>
    ${player.locked?`<p class="caption">Закреплено: ${esc(hero(player.locked.hero).name)} · позиция ${player.locked.role} ${canConfirm(player.id)?'<button class="button small" id="unlock">Снять закрепление</button>':''}</p>`:''}
    ${ex?`<div class="field"><span>Импорт публичной истории</span><div class="rightActions">
      <input id="profile-url" aria-label="Dotabuff или OpenDota" placeholder="Ссылка Dotabuff / OpenDota либо числовой ID" inputmode="url" value="${profile?esc('https://www.opendota.com/players/'+profile.accountId):''}">
      <button class="button small secondary" id="import-profile">Импортировать</button>
      ${profile?'<button class="button small ghost" id="clear-profile">Отвязать</button>':''}
     </div><p class="caption" id="profile-import-status">${profile?esc(profile.name)+' · '+(profile.status==='available'?'публичные матчи за '+profile.windowDays+' дней'+(Object.keys(profile.olderHeroes??{}).length?' и более ранние':''):'публичных матчей в выборке нет')+' · '+date(profile.fetchedAt):'Публичная статистика OpenDota видна участникам комнаты. Ссылка Dotabuff используется для определения ID.'}</p>
     ${profileAvailable?'<div id="role-pools" class="stack" aria-live="polite">Подбираем героев на пять позиций…</div>':''}
     </div>`:'<p class="caption">Импортировать статистику можно в профиле после добавления игрока.</p>'}
    <div class="field"><span>Избранные герои и комфорт от 0 до 1</span>
    <label class="checkline"><input type="checkbox" id="pool-only" ${checked(player.poolOnly??(!profileAvailable&&pool.length>0))}>Подбирать только из этого списка</label></div>
    <div id="pool-list" class="poolList"></div>
    <label class="field"><span>Поиск героя</span><input id="hero-search" type="search" placeholder="Имя героя"></label>
    <div class="hero-picker"></div>`,
    (owner()&&ex?'<button class="button ghost" id="invite">Приглашение</button><button class="button ghost" id="delete-player" '+disabled(room.board.players.length===1||Boolean(ex.locked))+'>Удалить игрока</button>':'')+saveBtn);
  // A modal edits a specific revision. A concurrent update must not be silently overwritten.
  const openedRevision=room.revision;
  function assertCurrent() { if (openedRevision!==room.revision) throw new Error('Комната изменилась. Откройте профиль заново.'); }
  const list=$('#pool-list');
  const rolePools=$('#role-pools',dialog);
  if (rolePools) api(roomPath('pool/'+player.id)).then(data=>{
    if (!rolePools.isConnected) return;
    rolePools.classList.add('rolePools');
    rolePools.innerHTML='<p class="caption">Кандидаты по опыту и мете до учёта пиков и банов. Позиции взяты из справочника героев.</p>'+
      catalog.positions.map(({id,short})=>`<div>
      <p class="caption"><strong>${id} · ${esc(short)}</strong></p>
      <div class="chips">${data.roles[id]?.map(({hero,personal:p})=>badge(hero,p.olderMatches?' · '+(p.matches??0)+' нед. + '+p.olderMatches+' стар.':p.matches?' · '+p.matches+' матч.':' · нет матчей')).join('')||'<span class="caption">Нет вариантов</span>'}</div>
    </div>`).join('');
  }).catch(e=>{if(rolePools.isConnected) rolePools.textContent=e.message;});
  function drawPool(){
    list.innerHTML=pool.map(id=>`<div class="poolRow">${badge(id)}
      <label>Комфорт <input data-comfort="${id}" aria-label="Комфорт ${esc(hero(id).name)}" type="number" min="0" max="1" step="0.05" value="${player.comfort[id]??''}" placeholder="0,50"></label>
      <button class="iconButton" aria-label="Убрать ${esc(hero(id).name)}" data-remove="${id}">×</button></div>`).join('');
  }
  function toggle(id) {
    const index=pool.indexOf(id);
    if(index!==-1){pool.splice(index,1);delete player.comfort[id];}
    else if(pool.length<50)pool.push(id);
    drawPool();
  }
  list.oninput=e=>{
    if(!e.target.matches('[data-comfort]'))return;
    const id=+e.target.dataset.comfort;
    if(e.target.value==='') delete player.comfort[id];
    else player.comfort[id]=Math.max(0,Math.min(1,Number(e.target.value)));
  };
  const update=lookup($('.hero-picker',dialog),$('#hero-search'),toggle,()=>pool);
  list.onclick=e=>{const b=e.target.closest('[data-remove]');if(b){toggle(+b.dataset.remove);update();}};
  drawPool();
  function sync(){
    player.name=$('#profile-name').value;
    player.preferred=+$('#preferred').value;
    player.roles=[...new Set([player.preferred,...$$('[data-role-option]:checked',dialog).map(b=>+b.value)])];
    player.wish=$('#wish').value;
    player.poolOnly=$('#pool-only').checked;
    player.floor=$('#floor').value===''?null:Number($('#floor').value);
    player.tradeNeed=$('#trade-need').value||null;
  }
  commit('[data-save]',async()=>{
    assertCurrent();sync();
    if (!ex) await mutate('board','PUT',{board:{...room.board,players:[...room.board.players,player]}});
    else await mutate('player','PUT',{player,clearProfile});
    dialog.close();
  });
  if ($('#clear-profile')) $('#clear-profile').onclick=()=>{
    clearProfile=true;$('#profile-import-status').textContent='Профиль будет отвязан при сохранении.';
  };
  if ($('#import-profile')) commit('#import-profile',async()=>{
    assertCurrent();
    const input=$('#profile-url').value;
    sync();
    if (!profileAvailable && player.poolOnly && !$('#pool-only').dataset.changed) player.poolOnly=false;
    await mutate('profile','POST',{player:player.id,input,config:player});
    draftPlayer({id:player.id}); notice('Профиль обновлён.');
  });
  $('#pool-only').onchange=e=>{e.target.dataset.changed='1';};
  if ($('#unlock')) commit('#unlock',async()=>{
    assertCurrent();
    await mutate('unlock','POST',{player:player.id});
    dialog.close();
  });
  if ($('#delete-player')) commit('#delete-player',async()=>{
    assertCurrent();
    await mutate('board','PUT',{board:{...room.board,players:room.board.players.filter(p=>p.id!==player.id)}});
    dialog.close();
  });
  if ($('#invite')) commit('#invite',async()=>{
    assertCurrent();
    const {token}=await mutate('invite','POST',{player:player.id});
    await refresh(false);
    const url=location.origin+'/?room='+room.id+'#invite='+token;
    modal('Приглашение для '+ex.name,`<p class="caption">Ссылка даёт право редактировать этот профиль и подтверждать его пики. Новое приглашение заменяет предыдущее.</p>
      <label class="field"><span>Ссылка</span><input id="invite-url" readonly value="${esc(url)}"></label>`,'<button class="button primary" id="copy-invite">Копировать</button>');
    commit('#copy-invite',async()=>{
      if(navigator.clipboard) await navigator.clipboard.writeText(url);
      else {$('#invite-url').select();if(!document.execCommand('copy'))throw new Error('Скопируйте выделенную ссылку.');}
      $('#copy-invite').textContent='Скопировано';
    });
  });
}
function configuration() {
  const b=room.board;
  const openedRevision=room.revision;
  modal('Настройки оценки',`
    <div class="field"><span>Функции в составе</span><div class="chips">${Object.entries(catalog.functions).map(([id,n])=>`<label class="checkline"><input data-need type="checkbox" value="${id}" ${checked(b.required.includes(id))}>${esc(n)}</label>`).join('')}</div></div>
    <label class="field"><span>Выборка меты по рангу</span><select id="rank"><option value="auto" ${selected(b.rank==='auto')}>По рангам игроков</option><option value="all" ${selected(b.rank==='all')}>Все ранги</option>${ranks.map((r,i)=>`<option value="${i+1}" ${selected(b.rank===String(i+1))}>${r}</option>`).join('')}</select></label>
    <label class="field"><span>Лимит пар «герой / позиция» на игрока</span><input id="limit" type="number" min="2" max="12" step="1" value="${b.limit}"></label>
    <label class="checkline"><input id="strict-roles" type="checkbox" ${checked(b.strictRoles)}>Фильтровать позиции по учебному справочнику</label>
    <p class="caption">У каждой доступной позиции есть хотя бы один кандидат при наличии подходящих героев. С включённым фильтром используются только позиции из справочника.</p>`,saveBtn);
  commit('[data-save]',async()=>{
    if(openedRevision!==room.revision) throw new Error('Доска изменилась. Откройте настройки заново.');
    await mutate('board','PUT',{board:{...room.board,required:$$('[data-need]:checked',dialog).map(x=>x.value),
      rank:$('#rank').value,limit:+$('#limit').value,strictRoles:$('#strict-roles').checked}});
    dialog.close();
  });
}
function chooseRun() {
  modal('Оценка драфта',`
    ${[['lab3','Арбитраж','Сравнить максимум Q с подбором, учитывающим уступку каждого игрока'],['compare','Сравнить три режима','Полный перебор, заявки и переговоры'],['exact','Полный перебор','Эталон среди заданных пар'],['bids','Обмен заявками','Координатор запрашивает замены при конфликте'],['negotiation','Переговоры','Агенты предлагают условные уступки']].map(([id,title,description])=>
      `<label class="methodChoice"><input name="method" type="radio" value="${id}" ${checked(id==='lab3')}><span><strong>${title}</strong><small>${description}</small></span></label>`).join('')}
    <label class="checkline"><input type="checkbox" id="live-matchups" checked>Загрузить статистику против текущих вражеских героев</label>
    <div id="legacy-options" hidden><label class="checkline"><input type="checkbox" id="llm" ${disabled(!catalog.provider.llm)}>Языковая модель для заявок${catalog.provider.llm?'':' (нужны настройки сервера)'}</label>
    <details><summary>Проверка сбоев</summary>
      <div class="fields2"><label class="field"><span>Сбой в первом раунде</span><select id="fault">
        <option value="none">Выключен</option><option value="silence">Нет ответа</option><option value="stale">Старая версия заявки</option><option value="invalid">Недопустимая заявка</option>
      </select></label><label class="field"><span>Агент</span><select id="fault-player">${room.board.players.map(p=>`<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></label></div>
      <label class="checkline"><input type="checkbox" id="recover" checked>Повторно запросить заявку по обычным правилам</label>
    </details></div>`,'<button class="button primary" data-launch>Запустить</button>');
  for(const radio of $$('input[name=method]',dialog)){
    radio.onchange=()=>{$('#legacy-options').hidden=radio.value==='lab3';};
  }
  commit('[data-launch]',async()=>{
    const options={method:$('input[name=method]:checked').value,llm:$('#llm').checked,live:$('#live-matchups').checked,
      fault:$('#fault').value,faultPlayer:$('#fault-player').value,recover:$('#recover').checked};
    if(options.method==='lab3') Object.assign(options,{fault:'none',llm:false,recover:false});
    dialog.close();await requestRun(options);
  });
}
function scenariosDialog() {
  modal('Сценарии драфта',`
    <div class="scenarios">${catalog.scenarios.map(s=>`<button class="scenario" data-scenario="${esc(s.id)}"><strong>${esc(s.title)}</strong><small class="caption">${esc(s.description)}</small></button>`).join('')}</div>
    <input id="scenario-file" type="file" accept=".json,application/json" hidden>`,
    '<button class="button ghost" id="import-scenario">Открыть JSON</button><button class="button ghost" id="export-scenario">Скачать текущую доску</button>');
  $('.scenarios',dialog).onclick=async e=>{
    const b=e.target.closest('[data-scenario]');if(!b)return;
    b.disabled=true;
    try {
      const study=tab==='labs';
      await createRoom(undefined,b.dataset.scenario);
      if(study){tab='labs';render();}
      dialog.close();notice('Сценарий открыт.');
    } catch(e){dialogError(e);}
    finally{b.disabled=false;}
  };
  $('#export-scenario').onclick=()=>{
    const board={...room.board,players:room.board.players.map(({profile,...p})=>p)};
    download('draft-scenario.json',JSON.stringify(board,null,2));
  };
  $('#import-scenario').onclick=()=>$('#scenario-file').click();
  $('#scenario-file').onchange=async e=>{
    const file=e.target.files[0];
    if(!file)return;
    try{
      if(file.size>90*1024)throw new Error('Файл слишком большой.');
      await createRoom(JSON.parse(await file.text()));
      dialog.close();notice('Доска открыта как новая комната.');
    }catch(error){dialogError(error);}
  };
}
function newRoom() {
  const saved=savedRooms().filter(x=>x.id!==room?.id);
  modal('Новая комната',`<p class="caption">Выберите пустую доску или учебный пример с пятью игроками.</p>
    ${saved.length?`<div class="field"><span>Ранее созданные комнаты</span><div class="scenarios">
    ${saved.map(x=>`<button class="scenario" data-open-saved="${esc(x.id)}">Комната ${esc(x.id.slice(0,6).toUpperCase())}</button>`).join('')}</div></div>`:''}`,
    '<button class="button ghost" id="with-demo">Учебный пример</button><button class="button primary" id="blank-room">Пустая доска</button>');
  for (const b of $$('[data-open-saved]',dialog)) b.onclick=()=>{
    const actual=saved.find(x=>x.id===b.dataset.openSaved);
    saveSession(actual);
    location.reload();
  };
  commit('#with-demo',async()=>{await createRoom();dialog.close();});
  commit('#blank-room',async()=>{
    await createRoom({players:[{id:'p1',name:'Игрок 1',preferred:2,roles:[2],pool:[],comfort:{},floor:null}],
      allies:[],enemies:[],bans:[],required:['initiate','control','save'],rank:'auto',limit:10,strictRoles:true});
    dialog.close();
  });
}
function csv() {
  const header=['run','revision','method','status','q','ms','rounds','messages','bytes','examined','rejected','fallbacks','fault','llm','live','target','variants','maxLoss','minimum','objective','conflicts','timeouts','violations'];
  const lines=room.summaries.flatMap(s=>s.results.map(r=>[s.id,s.revision,r.method,r.status,r.score,r.metrics.elapsedMs,
    r.metrics.rounds,r.metrics.messages,r.metrics.messageBytes,r.metrics.examined,r.metrics.rejected,r.metrics.fallbacks,s.settings.fault,s.settings.llm,s.settings.live,s.settings.faultPlayer,r.metrics.variants,r.metrics.maxLoss,r.metrics.minimum,r.metrics.objective,r.metrics.conflicts,r.metrics.timeouts,r.metrics.violations].join(',')));
  download('draft-results.csv',[header.join(','),...lines].join('\n'),'text/csv;charset=utf-8');
}
const actions={
  dispatch,'cancel-council':()=>mutate('council','POST',{cancel:true}),
  'back-board':()=>{$('[data-tab=draft]').click();},
  samples:scenariosDialog,
  study:b=>requestRun({method:b.dataset.id,fault:b.dataset.id==='lab4'?$('#trialFault').value:'none',
    faultPlayer:$('#trialPlayer').value,live:false}),
  'add-player':()=>draftPlayer(null),player:b=>draftPlayer({id:b.dataset.id}),picks:b=>editPicks(b.dataset.kind),
  settings:configuration,meta:async b=>{
    b.disabled=true;
    try {
      const x=await mutate('meta','POST',{});
      setCatalog({...catalog,heroes:x.heroes,provider:{...catalog.provider,...x.provider}});
      render();notice('Снимок OpenDota обновлён.');
    } finally {b.disabled=false;}
  },
  method:b=>{pickedMethod=b.dataset.id;pickedOption=0;eventStep=-1;render();},
  variant:b=>{pickedOption=Number(b.dataset.id);render();},
  trace:()=>{tab='agents';render();},
  event:b=>{eventStep=+b.dataset.index;render();},
  step:b=>{eventStep+=Number(b.dataset.dir);render();},
  confirm:async b=>{
    b.disabled=true;
    try {
      await mutate('confirm','POST',{run:run.id,method:activeResult().method,option:pickedOption,player:b.dataset.id});
      notice('Пик подтверждён. Следующая оценка использует новую версию доски.');
    } finally {b.disabled=false;}
  },
  history:async b=>{installRun(await api(roomPath('runs/'+b.dataset.id)));render();},
  json:()=>download('draft-run-'+run.id+'.json',JSON.stringify(run,null,2)),csv,
};
workspace.addEventListener('click',async e=>{
  const b=e.target.closest('[data-action]');
  if(!b||!actions[b.dataset.action])return;
  try{await actions[b.dataset.action](b);}catch(error){notice(error.message,true);}
});
$('.tabs').addEventListener('click',e=>{
  if(e.target.matches('[data-tab]')){tab=e.target.dataset.tab;history.replaceState(null,'',location.pathname+location.search+(tab==='council'?'#council':''));render();if(tab==='council')updateCouncil();}
});
$('#new-room').onclick=newRoom;
$('#scenario-btn').onclick=()=>room&&scenariosDialog();
$('#start-run').onclick=()=>room&&chooseRun();
dialog.addEventListener('close',()=>{if(room)render();});
async function boot(){
  setCatalog(await api('catalog'));
  const url=new URL(location.href);
  const id=url.searchParams.get('room');
  const invitation=new URLSearchParams(url.hash.substring(1)).get('invite');
  const old=JSON.parse(sessionStorage.getItem('draft-council-session')||'null');
  if (id && invitation) saveSession({id,token:invitation});
  else if (old && (!id||old.id===id)) session=old;
  else session=id?savedRooms().find(r=>r.id===id):savedRooms()[0];
  if (session) {
    try {
      await refresh(false);
      if(room.summaries[0]) installRun(await api(roomPath('runs/'+room.summaries[0].id)));
      render();
    } catch(e) { session=null; sessionStorage.removeItem('draft-council-session');notice(e.message,true); }
  }
  if (!room) {
    await createRoom();
    await requestRun({method:'lab3'});
  }
  if(url.hash==='#council') $('[data-tab=council]').click();
  setInterval(()=>refresh().catch(()=>{}),2500);
}
boot().catch(e=>{$('#loading').textContent='Не удалось открыть приложение. '+e.message;notice(e.message,true);});
