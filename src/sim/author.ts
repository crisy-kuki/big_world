import { type Feature, type RuleBook, type Verb, type Origin, type Place } from './model';
import { parseBook } from './rules';
import { checkText } from './limits';

export const moduleNames:Record<Feature,string>={
  learning:'学习与传授',production:'生产',exchange:'交换',organizations:'组织',family:'结伴与家庭',birth:'繁衍',
  aging:'衰老',death:'死亡',innovation:'技术演化',environment:'环境与迁移',messaging:'远程传播',
  succession:'交接',rebirth:'新生',crossing:'跨世界',parallel:'平行分支',
};
export const verbNames:Record<Verb,string>={
  move:'前往',inspect:'调查',talk:'交流',give:'赠送',trade:'交换',produce:'生产',train:'训练',learn:'学习',adopt:'兼任',
  drop:'卸任',create:'创造',found:'建立',join:'加入',leave:'退出',ally:'结盟',compete:'竞争',help:'帮助',oppose:'阻止',
  mediate:'调停',profit:'获利',use:'使用',build:'重建',teach:'传授',bond:'结伴',wait:'等待',
};

export function emptyBook():RuleBook {
  return {version:2,title:'未命名世界',description:'',terms:{actor:'个体',site:'地点',group:'组织',cycle:'周期',medium:'消息'},
    calendar:{hoursPerDay:24,daysPerMonth:30,monthsPerYear:12},features:[],
    species:[{name:'类型 A',abilities:[]}],attributes:[],skills:[],resources:[],items:[],roles:[],recipes:[],abilities:[],
    laws:[],technology:[],institutions:[],sites:[makeSite('A')],roads:[],actors:[makeActor('A1','类型 A','A')],
    groups:[],tensions:[],signal:{hoursPerHop:1,distortion:0}};
}
function makeSite(name:string):Place {
  return {name,terrain:'未分类',stock:{},supply:{},demand:{},condition:80,knowledge:[],institution:''};
}
function makeActor(name:string,species:string,site:string):Origin {
  return {name,species,site,age:0,traits:[],desire:'',fear:'',boundary:'',secret:'',roles:[],assets:{},skills:{},attributes:{},knowledge:[]};
}
export const outline='名称、物种、地点、个体、资源、技能、模块。各项单独成行，名称之间用顿号分开。';
/** Offline authoring accepts a finite vocabulary. Unknown declarations never turn into implicit rules. */
export function fromOutline(text:string):RuleBook {
  checkText(text);
  const b=emptyBook();
  const lines=new Map<string,string[]>();
  for (const line of text.trim().split(/[\n；;]/)) {
    if(!line.trim()) continue;
    const pair=line.match(/^\s*([^:：]+?)\s*[:：]\s*(.+)$/);
    if(!pair || !['名称','物种','地点','个体','资源','技能','模块','描述','属性','物品','技术','身份','货币','寿命','制度','地形'].includes(pair[1]))
      throw new Error('无法离线解释「'+line.slice(0,35)+'」。使用分项格式或 AI 共创。');
    lines.set(pair[1],pair[1]==='描述'?[pair[2]]:pair[2].split(/[、,，]/).map(v=>v.trim()).filter(Boolean));
  }
  if(!lines.size) throw new Error('请先填写设定');
  const fields=(k:string)=>lines.get(k)??[];
  const value=(k:string)=>fields(k)[0];
  b.title=value('名称')||b.title; b.description=value('描述')||'';
  b.skills=fields('技能'); b.attributes=fields('属性'); b.resources=fields('资源'); b.items=fields('物品');
  b.technology=fields('技术'); b.institutions=fields('制度');
  if(value('货币')&&!['无','没有','无货币'].includes(value('货币'))) {
    b.currency=value('货币'); if(!b.resources.includes(b.currency)) b.resources.push(b.currency);
  }
  b.features=fields('模块').map(s=>{
    const f=(Object.keys(moduleNames) as Feature[]).find(k=>k===s || moduleNames[k]===s);
    if(!f) throw new Error('不支持的模块「'+s+'」');
    return f;
  });
  if(value('物种')) b.species=fields('物种').map(name=>({name,abilities:[]}));
  if(value('寿命')&&!['无','无限','不老','无上限'].includes(value('寿命'))) for (const s of b.species) s.lifespan=Number(value('寿命'));
  if(value('地点')) b.sites=fields('地点').map(makeSite);
  b.sites.forEach((s,i)=>{
    s.terrain=fields('地形')[i]??value('地形')??s.terrain;
    s.institution=value('制度')??'';
    if(i) b.roads.push({from:b.sites[i-1].name,to:s.name,hours:b.calendar.hoursPerDay});
    for(const k of b.resources){s.stock[k]=8;s.supply[k]=i%2?1:3;s.demand[k]=2;}
  });
  b.roles=fields('身份').map((name,i)=>({name,level:0,bonus:1,skill:b.skills[i],output:b.resources[i]}));
  b.actors=(value('个体')?fields('个体'):['A1']).map((name,i)=>{
    const a=makeActor(name,b.species[i%b.species.length].name,b.sites[Math.floor(i/2)%b.sites.length].name);
    for(const k of b.resources) a.assets[k]=3;
    return a;
  });
  if(b.features.includes('production')) b.recipes=b.resources.map((name,i)=>({
    name,inputs:{},outputs:{[name]:1},hours:1,skill:b.skills[i],
  }));
  return parseBook(b);
}
