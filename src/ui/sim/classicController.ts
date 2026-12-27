import type { Character, Item, SkillKey } from '@/types/character';
import type { GameCommand, SceneAction } from '@/types/scene';
import type { WorldSave } from '@/types/world';
import { dispatchGameCommand } from '@/engine/gameController';
import { buildCurrentScene } from '@/engine/sceneEngine';
import { canRetireCharacter, settleDeath } from '@/engine/deathAndLegacy';
import { searchExpired } from '@/engine/kinSearch';
import { advanceDays } from '@/engine/timeAndSim';
import { migrateSave } from '@/storage/migrations';
import { rememberEvent } from '@/sim/memory';
import { current, period, year, type World } from '@/sim/model';
import { agentFrom } from '@/sim/start';
import { record, visit } from '@/sim/history';
import { advance } from '@/sim/play';
import { assignName, attributes, key, refreshClassicGoals, skills } from '@/data/classicSimulation';
import type { ClassicState } from '@/data/classicState';
import { validateEraPack } from '@/data/eraPackSchema';

type Choice = { label:string; command:GameCommand };
const date = (save: WorldSave) => save.year * 360 + save.dayOfYear - 1;
const tally = (items: Item[]) => {
  const quantities:Record<string,number> = {};
  for (const item of items) {
    const k=key(item.name);
    quantities[k]=(quantities[k]??0)+1;
  }
  return quantities;
};

function checked(w:World) {
  const c=w.classic;
  if (!c) throw new Error('没有可继续的经典进度。');
  if (c.warning) throw new Error(c.warning);
  if (c.hour>w.hour || c.people[c.save.activeCharacterId]!==w.player ||
      Object.values(c.sites).some(k=>!w.sites[k]) || Object.values(c.people).some(k=>!w.agents[k])) {
    throw new Error('经典进度与当前身份或时历不匹配。可恢复上一步或只保留模拟进度。');
  }
  return c;
}

/** Validate the embedded engine data at the adapter boundary, without mutating either timeline. */
export function classicView(w:World) {
  const c=checked(w);
  migrateSave(c.save);
  validateEraPack(c.pack);
  const incompatible=c.save.activeQuests.find(q=>q.status==='active' &&
    !c.pack.questArchetypes.find(a=>a.id===q.archetypeId)?.stages.some(s=>s.id===q.currentStageId));
  if (incompatible) throw new Error('原时代包缺少「'+incompatible.title+'」的当前阶段，请恢复原包或继续独立模拟。');
  return buildCurrentScene(c.save,c.pack);
}

export function assertClassicReady(w:World):void {
  if (!w.classic || w.classic.warning) return;
  const {save}=checked(w);
  if (save.pendingRoll || save.phase!=='adult' || save.activeTroubleCrisis) {
    throw new Error('请先在「经典故事」完成当前掷骰、战斗或阶段选择。');
  }
}

function updateRelationships(c:ClassicState, w:World, person:Character) {
  const a=w.agents[c.people[person.id]];
  const linked=(ids:string[])=>ids.map(id=>c.people[id]).filter(Boolean);
  const family=person.family;
  const partner=family.spouseId && c.people[family.spouseId];
  if (partner && w.agents[partner]?.alive && a.alive) a.partner=partner;
  a.family=[...new Set([...a.family,...linked([...family.parentIds,...family.childIds,...family.siblingIds]),
    ...(partner?[partner]:[])])];
  for (const r of person.relationships) if (c.people[r.targetId]) a.bonds[c.people[r.targetId]]=r.affinity;
}

/** The sim owns locations and countable possessions between turns. Classic item IDs
 * are kept for any copies still held. Anonymous simulation goods are not minted as relics. */
function toClassic(w:World,c:ClassicState) {
  const sites = new Map(Object.entries(c.sites).map(([id,name])=>[name,id]));
  const people = new Map(Object.entries(c.people).map(([id,name])=>[name,id]));
  const removed:Item[]=[];
  for (const person of Object.values(c.save.characters)) {
    const a=w.agents[c.people[person.id]];
    if (!a || person.status==='dead') continue;
    person.locationId=sites.get(a.site)??person.locationId;
    person.reputation=a.reputation;
    if (w.rules.currency) person.money=Math.floor(a.assets[w.rules.currency]??0);
    for (const k of Object.keys(skills) as SkillKey[]) person.skills[k]=Math.floor(a.skills[skills[k]]??0);
    for (const [name,affinity] of Object.entries(a.bonds)) {
      const targetId=people.get(name);
      if (!targetId || targetId===person.id) continue;
      const link=person.relationships.find(r=>r.targetId===targetId);
      if (link) link.affinity=affinity;
      else person.relationships.push({targetId,type:'acquaintance',affinity});
    }
    const kept:Record<string,number>={};
    person.inventory=person.inventory.filter(item=>{
      const k=key(item.name);
      kept[k]=(kept[k]??0)+1;
      if (kept[k]<=(a.assets[k]??0)) return true;
      removed.push(item);
      return false;
    });
    if (!a.alive && person.id!==c.save.activeCharacterId) {
      person.status='dead';
      person.hp=0;
    }
  }
  for (const item of removed) {
    const k=key(item.name);
    const receiver=Object.values(c.save.characters).find(p=>p.status==='alive' &&
      (w.agents[c.people[p.id]]?.assets[k]??0)>(tally(p.inventory)[k]??0));
    if (receiver) receiver.inventory.push(item);
  }
}

function fromClassic(w:World,c:ClassicState,prior:WorldSave) {
  const save=c.save;
  const old=w.player;
  const origin=current(w).site;
  const names = new Set([...Object.keys(w.agents),...Object.keys(w.groups)]);
  for (const person of Object.values(save.characters)) {
    if (!c.people[person.id]) c.people[person.id]=assignName(names,person.name);
  }
  for (const person of Object.values(save.characters)) {
    const name=c.people[person.id], before=prior.characters[person.id];
    const site=c.sites[person.locationId];
    if (!site) throw new Error('无法对应经典地点「'+person.locationId+'」，这一步尚未保存。');
    const isNew=!w.agents[name];
    const role=key(person.occupation);
    if (!w.rules.roles.some(r=>r.name===role)) w.rules.roles.push({name:role,level:0,bonus:0});
    const a=w.agents[name]??=agentFrom(w,{name,site,age:Math.max(0,save.year-person.birthYear),
      species:w.rules.species[0].name,roles:[role],traits:person.traits.map(key),desire:person.goal,
      fear:person.trouble?.summary??'',boundary:'',secret:person.secret,skills:{},attributes:{},assets:{},knowledge:[]});
    if (isNew || before?.locationId!==person.locationId || person.id===save.activeCharacterId) a.site=site;
    if (isNew || person.id===save.activeCharacterId || before?.status!==person.status) a.alive=person.status==='alive';
    a.retired=!!person.retired;
    if (isNew || person.id===save.activeCharacterId) a.age=Math.max(0,(person.deathInfo?.year??save.year)-person.birthYear);
    a.born=person.birthYear*year(w);
    if (!a.alive && a.partner) {
      const partner=w.agents[a.partner];
      if (partner?.partner===a.id) delete partner.partner;
      delete a.partner;
    }
    if (person.id===save.activeCharacterId || isNew || before?.reputation!==person.reputation) a.reputation=person.reputation;
    if (w.rules.currency && (isNew || before?.money!==person.money || person.id===save.activeCharacterId)) {
      a.assets[w.rules.currency]=Math.max(0,person.money);
    }
    for (const k of Object.keys(skills) as SkillKey[]) {
      if (isNew || person.skills[k]!==before?.skills[k]) a.skills[skills[k]]=person.skills[k];
    }
    for (const k of Object.keys(attributes) as (keyof typeof attributes)[]) a.attributes[attributes[k]]=person.attributes[k];
    const earlier=tally(before?.inventory??[]), now=tally(person.inventory);
    for (const k of new Set([...Object.keys(earlier),...Object.keys(now)])) {
      if (!w.rules.items.includes(k) && !w.rules.resources.includes(k)) {
        w.rules.items.push(k);
        for (const s of Object.values(w.sites)) s.prices[k]=1;
        for (const actor of Object.values(w.agents)) actor.assets[k]??=0;
      }
      a.assets[k]=Math.max(0,(a.assets[k]??0)+(now[k]??0)-(earlier[k]??0));
    }
  }
  for (const person of Object.values(save.characters)) updateRelationships(c,w,person);
  w.player=c.people[save.activeCharacterId];
  if (old!==w.player) {
    w.lineage.push({id:old,successor:w.player,at:w.hour,died:!w.agents[old].alive});
    w.generation=save.generation;
    delete w.paused; delete w.queue; delete w.suspended; delete w.tracked;
    w.contacts=[...new Set([...current(w).family,...Object.keys(current(w).bonds)])].filter(id=>w.agents[id]?.alive);
    w.reports=w.reports.map(r=>current(w).known.includes(r.fact)?r:{...r,confirmed:false,via:w.agents[old].name+'留下的记录'});
  }
  refreshClassicGoals(w);
  if (old!==w.player || origin!==current(w).site) visit(w);
}

/** The classic yearly tick sees the simulation as it stood on that exact date.
 * Intermediate worker checkpoints are persistence details, not new story turns. */
export function syncClassic(w:World):void {
  const c=w.classic;
  if (!c || c.warning) return;
  if (c.people[c.save.activeCharacterId]!==w.player) {
    c.warning='已通过模拟交接更换身份。原经典故事暂存于分支内，可恢复上一步改走经典接替，或独立模拟。';
    return;
  }
  checked(w);
  if (w.queue?.status==='running' && w.hour%year(w)!==0 && current(w).alive) return;
  const days=Math.floor(w.hour/period(w))-Math.floor(c.hour/period(w));
  if (days<0) throw new Error('分支时历早于经典进度，无法同步。');
  if (w.hour===c.hour && (c.save.phase!=='adult' || current(w).alive)) return;
  c.save=structuredClone(c.save);
  toClassic(w,c);
  const previous=c.save;
  if (days>0) c.save=advanceDays(previous,days,c.pack);
  if (!current(w).alive && c.save.phase==='adult') c.save=settleDeath(c.save,'生命走到尽头',c.pack);
  if (c.save.year!==previous.year || c.save.phase!==previous.phase) fromClassic(w,c,previous);
  c.revision+=w.hour-c.hour;
  c.hour=w.hour;
}

function commandFor(a:SceneAction):GameCommand | undefined {
  const p=a.payload;
  switch (a.kind) {
    case 'quest':return {type:'QUEST_OPTION',questId:String(p.questId),optionId:String(p.optionId)};
    case 'accept_quest':return {type:'ACCEPT_QUEST',offer:p.offer as Extract<GameCommand,{type:'ACCEPT_QUEST'}>['offer']};
    case 'travel':return {type:'TRAVEL',destLocationId:String(p.destLocationId),multiHop:!!p.multiHop};
    case 'aftermath':return {type:'AFTERMATH_ACTION',verb:p.verb as Extract<GameCommand,{type:'AFTERMATH_ACTION'}>['verb'],
      hookId:p.hookId as string|undefined};
    case 'combat':return {type:'COMBAT_ACTION',stance:p.stance as Extract<GameCommand,{type:'COMBAT_ACTION'}>['stance']};
    case 'rest':return {type:'REST'};
    case 'heal':return {type:'HEAL'};
    case 'odd_job':return {type:'ODD_JOB'};
    case 'outlaw_job':return {type:'OUTLAW_JOB'};
    case 'roleplay_trait':return {type:'ROLEPLAY_TRAIT',traitName:String(p.traitName)};
    case 'trace':return {type:'INTERACT_TRACE',traceId:String(p.traceId),verb:p.verb as 'bury'|'loot'|'inspect'};
    case 'trouble':return {type:'TROUBLE_ACTION',optionId:String(p.optionId)};
    case 'passing_years':return {type:'START_PASSING_YEARS',years:1};
    case 'explore':return {type:'EXPLORE_LOCAL'};
  }
}

export function classicChoices(w:World, scene=classicView(w)):Choice[] {
  const {save,sites}=checked(w);
  const pc=save.characters[save.activeCharacterId], roll=save.pendingRoll;
  const list:Choice[]=[];
  const add=(label:string,command:GameCommand)=>list.push({label,command});
  if (roll) {
    const resolve=(label:string,decision:'accept'|'reroll'|'shift_tier'|'push')=>
      add(label,{type:'RESOLVE_PENDING_ROLL',rollId:roll.rollId,decision});
    resolve('确认结果','accept');
    if (roll.canUseFate && !roll.fateUsed) {resolve('命运点重掷','reroll');resolve('命运点升档','shift_tier');}
    if (roll.canPush && roll.tier==='failure' && !roll.pushed && !roll.fateUsed) resolve('冒险再试','push');
    return list;
  }
  if (save.phase==='death_settlement') {
    for (const c of save.deathSettlementState?.candidates??[]) add('接替 · '+c.name+' · '+c.relationLabel,
      {type:'CHOOSE_TAKEOVER',candidateId:c.characterId});
    add('投胎新生',{type:'CHOOSE_REINCARNATE'});
    return list;
  }
  if (save.phase==='infancy') {
    if (save.generation>1) add('快进至成年',{type:'INFANCY_SKIP'});
    for (const domain of ['weather','war','wildlife','health'] as const)
      add({weather:'天气',war:'战事',wildlife:'山野',health:'健康'}[domain],{type:'INFANCY_CHOOSE_DOMAIN',domain});
    return list;
  }
  if (save.phase==='passing_years') return [{label:'读完流年，继续',command:{type:'CONFIRM_PASSING_YEARS'}}];
  for (const a of scene.actions) {
    if (a.disabled) continue;
    const command=commandFor(a);
    if (command) add((a.kind==='passing_years'?'度过一年':a.label)+(a.dc?' · 难度 '+a.dc:''),command);
  }
  if (save.phase!=='adult' || save.activeTroubleCrisis) return list;
  for (const q of scene.activeQuestsSummary??[]) if (!q.isTracked) add('追踪 · '+q.title,{type:'TRACK_QUEST',questId:q.id});
  for (const wish of save.pendingWishChoices??[]) add('立愿 · '+wish.title,{type:'CHOOSE_WISH',wishId:wish.id});
  const wish=pc.wish;
  if (!save.pendingWishChoices?.length && wish?.kind==='find_kin' && !wish.completed) {
    const search=wish.search;
    if (!search) add('拆开旧家书',{type:'KIN_SEARCH',action:'letter'});
    else if (search.stage!=='resolved') {
      const dest=search.stage==='archive'?search.archiveId:search.refugeId;
      if (pc.locationId!==dest) add('循线前往 · '+sites[dest],{type:'TRAVEL',destLocationId:dest,multiHop:true});
      else if (search.stage==='archive') {
        add('查阅旧军籍',{type:'KIN_SEARCH',action:'records'});
        add('请旧部作保',{type:'KIN_SEARCH',action:'contacts'});
      } else if (searchExpired(save,search)) add('带回遗物祭告族人',{type:'KIN_SEARCH',action:'memorial'});
      else {
        add('接回故乡',{type:'KIN_SEARCH',action:'home'});
        add('保护藏身处',{type:'KIN_SEARCH',action:'hide'});
        add('报知官府',{type:'KIN_SEARCH',action:'report'});
      }
    }
  }
  if (canRetireCharacter(save).eligible) add('归隐并选择接替者',{type:'RETIRE_CHARACTER'});
  return list;
}

export function classicStep(world:World, command:GameCommand, revision:number):World {
  const w=structuredClone(world);
  const c=checked(w);
  if (c.revision!==revision) throw new Error('这项选择已结算，请查看当前阶段。');
  if (w.queue?.status==='running' || w.journey) throw new Error('请先暂停或取消排队行动，完成在途行程。');
  if (c.hour!==w.hour) syncClassic(w);
  const offered=classicChoices(w).find(a=>JSON.stringify(a.command)===JSON.stringify(command));
  if (!offered) throw new Error('此选择已过期，进度没有改变。');
  const before=c.save;
  const next=dispatchGameCommand(before,offered.command,c.pack).save;
  const days=date(next)-date(before);
  if (days<0) throw new Error('原故事会将时间倒退，本次行动已取消。');
  if (days) {
    // Only the classic roll settles the protagonist's death during a classic action.
    // Reincarnation can jump across years while the previous character is dead.
    const old=current(w);
    const alive=old.alive, features=w.rules.features;
    old.alive=true;
    w.rules.features=features.filter(f=>f!=='death');
    try {advance(w,days*period(w));}
    finally {w.rules.features=features;old.alive=alive;}
  }
  c.save=next;
  c.hour=w.hour;
  c.revision++;
  fromClassic(w,c,before);
  const last=next.narrativeLog.at(-1);
  const text=last && last.id!==before.narrativeLog.at(-1)?.id ? last.text : offered.label;
  const fact=record(w,{site:current(w).site,actor:w.player,personal:true,text:'经典故事 · '+text});
  rememberEvent(w,current(w),text,undefined,fact.id);
  return w;
}

export function leaveClassic(world:World) {
  const w=structuredClone(world);
  delete w.classic;
  for (const a of Object.values(w.agents)) a.objectives=a.objectives.filter(g=>!g.id.startsWith('classic/'));
  record(w,{site:current(w).site,actor:w.player,personal:true,text:'结束经典衔接，从此按本时间线的规则继续。'});
  return w;
}
