const p=(id,name,preferred,roles,pool,values, extra={})=>({
  id,name,preferred,roles,pool,comfort:Object.fromEntries(pool.map((h,i)=>[h,values[i]??.5])),
  floor:null,locked:null,...extra,
});
const base = {rank:'all',limit:10,enemies:[6,35],bans:[14],allies:[],required:['initiate','control','save'],strictRoles:true};
const mid = [
  p('p1','Игрок 1',2,[2,3],[13,129],[.90,.78]),
  p('p2','Игрок 2',2,[2,3],[11,49],[.95,.32]),
];
const team = [
  p('p1','Керри',1,[1],[8,41,48],[.91,.84,.70]),
  p('p2','Мид',2,[2,3],[13,49,129],[.94,.82,.76]),
  p('p3','Офлейн',3,[2,3],[129,2,11],[.97,.78,.56]),
  p('p4','Четвёрка',4,[4,5],[86,26,87,91],[.95,.83,.73,.64]),
  p('p5','Пятёрка',5,[4,5],[86,5,50,111],[1,.85,.71,.61]),
];
export const scenarios = [
  {id:'five',title:'Команда из пяти',description:'Полный состав и конкуренция за Rubick.',board:{...base,players:team}},
  {id:'mid',title:'Спор за мид',description:'Два игрока хотят вторую позицию и готовы уступить.',board:{...base,players:mid,required:['initiate','control']}},
  {id:'pivot',title:'Пик соперника',description:'Соперник забрал Mars, доступные уступки изменились.',board:{...base,players:mid,enemies:[129,6],required:['initiate','control']}},
  {id:'hero',title:'Один герой на двоих',description:'Оба саппорта хотят выбрать Rubick.',board:{...base,players:team.slice(3),allies:[{hero:8,role:1},{hero:13,role:2},{hero:129,role:3}]}},
  {id:'strict',title:'Мид без уступок',description:'Обоим игрокам разрешена только позиция 2.',board:{...base,players:mid.map(x=>({...x,roles:[2]}))}},
  {id:'locked',title:'Закреплённый союзник',description:'У первого игрока уже подтверждён Juggernaut.',board:{...base,players:team.map((x,i)=>i?x:{...x,locked:{hero:8,role:1}})}},
  {id:'solo',title:'Личный драфт',description:'Рекомендация одному участнику с известными союзниками.',board:{...base,players:[team[1]],allies:[{hero:8,role:1},{hero:2,role:3}]}},
  {id:'functions',title:'Нужно спасение',description:'Оценка зависит от того, покрывает ли состав требуемые функции.',board:{...base,required:['save','push','frontline'],players:team}},
  {id:'blocked',title:'Основной пул забанен',description:'Два самых комфортных героя исключены.',board:{...base,players:team,bans:[8,13,14]}},
  {id:'floor',title:'Ограничение уступки',description:'Игрок отказывается от пар ниже личного порога.',board:{...base,players:[mid[0],{...mid[1],floor:.74}]}},
  {id:'condition',title:'Уступка с условием',description:'Первый игрок согласен сменить позицию, если состав умеет спасать союзников.',board:{...base,players:[{...mid[0],tradeNeed:'save'},mid[1]],allies:[{hero:111,role:5}]}},
  {id:'no-pool',title:'Открытый пул',description:'Кандидаты строятся из всего каталога.',board:{...base,players:[{...team[1],pool:[],comfort:{}}],allies:[]}},
];
export const sample = id=>structuredClone(scenarios.find(s=>s.id===id)?.board ?? scenarios[0].board);
