import { describe, expect, it } from 'vitest';
import { classicBranch } from '@/data/classicSimulation';
import { assertClassicReady, classicChoices, classicStep, syncClassic } from '@/ui/sim/classicController';
import { BUILTIN_ERA_LIST } from '@/data/eraRegistry';
import { createWorld } from '@/engine/worldGen';
import { acceptQuest, generateQuestOffers } from '@/engine/questEngine';
import { skipInfancy, spawnNewborn } from '@/engine/infancy';
import { settleDeath } from '@/engine/deathAndLegacy';
import { current, period, type World } from '@/sim/model';
import { loadSnapshot } from '@/sim/snapshot';
import { runText } from '@/sim/play';
import { runBatch } from '@/sim/queue';
import type { GameCommand } from '@/types/scene';

function choose(w: World, type: GameCommand['type']) {
  const option = classicChoices(w).find(c => c.command.type === type);
  if (!option) throw new Error(type + ' 不可用 · ' + classicChoices(w).map(c => c.label).join('/'));
  return classicStep(w, option.command, w.classic!.revision);
}

describe.each(BUILTIN_ERA_LIST)('原档分支实玩 $id', ({loader, id, defaultSupernatural}) => {
  const pack = loader();
  function source() {
    const original = createWorld({seed:'bridge',eraId:id,presetId:pack.presets[0].id,chaos:'peaceful',
      supernatural:defaultSupernatural},pack);
    const save = skipInfancy(spawnNewborn(original,pack),pack,{allowGen1:true});
    save.pendingWishChoices = [];
    return save;
  }

  if (id==='ancient') it('年界固定结算，设备预算与中途读档不改变经典分支的时历、人物、资产、随机状态或消息',()=>{
    const original=classicBranch(pack,source());
    function wait(duration:number,days:number) {
      let w=runBatch(original,{type:'start',intents:[{verb:'wait',amount:duration*period(original)}]},
        {days,steps:4},syncClassic);
      while (w.queue) {
        syncClassic(w);
        expect(['running','event']).toContain(w.queue.status);
        w=loadSnapshot(JSON.parse(JSON.stringify(w)));
        w=runBatch(w,{type:'continue',quiet:true},{days,steps:4},syncClassic);
      }
      syncClassic(w);
      expect(w.hour-original.hour).toBe(duration*period(w));
      expect(w.facts.filter(f=>f.text.startsWith('重返'))).toHaveLength(0);
      return JSON.parse(JSON.stringify(w));
    }
    expect(wait(3,1)).toEqual(wait(3,3));
    const a=wait(362,180);
    expect(a).toEqual(wait(362,360));
    expect(a).toEqual(wait(362,720));
    expect(a.classic.save.year).toBe(original.classic!.save.year+1);
  },30_000);

  it('原委托保留可选路线和待决骰，读档后不能重复确认、重复收钱或重复走时', () => {
    const initial = source();
    const save = acceptQuest(initial, generateQuestOffers(initial,pack)[0],pack);
    const before = structuredClone(save);
    let w = classicBranch(pack, save);
    if (!classicChoices(w).some(c => c.command.type === 'QUEST_OPTION')) w = choose(w,'TRAVEL');
    const pending = choose(w,'QUEST_OPTION');
    expect(pending.classic!.save.pendingRoll?.purpose).toBe('quest');
    expect(() => assertClassicReady(pending)).toThrow();
    const loaded = loadSnapshot(JSON.parse(JSON.stringify(pending)));
    const command = classicChoices(loaded)[0].command;
    const result = choose(loaded,'RESOLVE_PENDING_ROLL');
    const snapshot = structuredClone(result.classic!.save);
    const elapsed = result.hour;
    expect(() => classicStep(result,command,loaded.classic!.revision)).toThrow();
    syncClassic(result);
    syncClassic(result);
    expect(result.hour).toBe(elapsed);
    expect(current(result).assets[result.rules.currency!]).toBe(snapshot.characters[snapshot.activeCharacterId].money);
    expect(result.classic!.save.dayOfYear).toBe(snapshot.dayOfYear);
    expect(save).toEqual(before);
  });

  it('模拟行动的整日、零余小时和财物只结算一次', () => {
    const save = source();
    const w = classicBranch(pack,save);
    current(w).assets[w.rules.currency!] += 5;
    let next = runText(w,'等待 23 小时');
    syncClassic(next);
    expect(next.classic!.save.dayOfYear).toBe(save.dayOfYear);
    next = runText(next,'等待 1 小时');
    syncClassic(next);
    syncClassic(next);
    expect(next.classic!.save.dayOfYear).toBe(save.dayOfYear + 1);
    expect(next.hour-w.hour).toBe(period(w));
    expect(next.classic!.save.characters[save.activeCharacterId].money).toBe(save.characters[save.activeCharacterId].money+5);
  });

  it('从家书、查档、掷骰到接亲，全程沿用经典寻亲线，加入的亲人可以再读档', () => {
    const save=source();
    const hero=save.characters[save.activeCharacterId];
    hero.money=500;
    hero.wish={id:'kin',kind:'find_kin',title:'找回亲属',description:'查访去处',completed:false};
    let w=classicBranch(pack,save);
    w=choose(w,'KIN_SEARCH');
    const kin=()=>w.classic!.save.characters[save.activeCharacterId].wish!;
    expect(kin().search?.stage).toBe('archive');
    for (let i=0;i<24 && !kin().completed;i++) {
      const s=w.classic!.save;
      const search=kin().search!;
      const dest=search.stage==='archive'?search.archiveId:search.refugeId;
      if (s.pendingRoll) w=choose(w,'RESOLVE_PENDING_ROLL');
      else if (s.phase==='combat') w=choose(w,'COMBAT_ACTION');
      else if (s.characters[save.activeCharacterId].locationId!==dest) w=choose(w,'TRAVEL');
      else w=choose(w,'KIN_SEARCH');
    }
    expect(kin().search?.ending).toBe('home');
    const id=kin().targetNpcId!;
    expect(w.agents[w.classic!.people[id]].alive).toBe(true);
    expect(loadSnapshot(JSON.parse(JSON.stringify(w))).classic!.save.characters[id].name).toBe(kin().search!.name);
    expect(hero.wish.search).toBeUndefined();
  });

  it('未执行的行动仍在运行时不可绕开队列，发生普通模拟交接后原剧情显式暂停',()=>{
    const w=classicBranch(pack,source());
    w.queue={status:'running',steps:[{verb:'inspect'}],owner:w.player,cursor:0,elapsed:0};
    expect(()=>choose(w,'REST')).toThrow('排队');
    delete w.queue;
    w.player=Object.keys(w.agents).find(name=>name!==w.player)!;
    syncClassic(w);
    expect(w.classic?.warning).toContain('模拟交接');
    expect(()=>classicChoices(w)).toThrow('模拟交接');
  });

  it('原战斗可从分支继续，死亡结算可选接替者、处理身后事', () => {
    const save = source();
    const battle = classicBranch(pack,{...save, phase:'combat',combatState:{
      round:1, enemyName:'对方',enemyAttack:1,enemyDefense:7,enemyHp:8,enemyMaxHp:8,contextLabel:'相遇',log:[],
    }});
    const roll = choose(battle,'COMBAT_ACTION');
    expect(roll.classic!.save.pendingRoll?.purpose).toBe('combat');
    expect(choose(roll,'RESOLVE_PENDING_ROLL').classic!.save.pendingRoll?.rollId).not.toBe(roll.classic!.save.pendingRoll!.rollId);
    const dead = classicBranch(pack,settleDeath(save,'终老',pack));
    dead.suspended={paused:{event:dead.events[0].id,remaining:42}};
    const handover = choose(dead,'CHOOSE_TAKEOVER');
    expect(handover.suspended).toBeUndefined();
    expect(handover.player).not.toBe(dead.player);
    expect(handover.generation).toBe(dead.generation+1);
    expect(handover.classic!.save.phase).toBe('aftermath');
    expect(choose(handover,'AFTERMATH_ACTION').classic!.revision).toBeGreaterThan(handover.classic!.revision);
  });

  if (id==='ancient') it('投胎后再次成年，经典跨年与模拟小时一致，原角色保持死亡',()=>{
    const save=source();
    const w=classicBranch(pack,settleDeath(save,'终老',pack));
    const newborn=choose(w,'CHOOSE_REINCARNATE');
    expect(newborn.classic!.save.phase).toBe('infancy');
    expect(newborn.agents[w.player].alive).toBe(false);
    const adult=choose(newborn,'INFANCY_SKIP');
    expect(adult.classic!.save.phase).toBe('adult');
    expect(adult.hour-w.hour).toBe((adult.classic!.save.year-save.year)*360*period(w));
    expect(adult.player).toBe(newborn.player);
    expect(adult.generation).toBe(2);
    expect(loadSnapshot(JSON.parse(JSON.stringify(adult))).classic!.save.activeCharacterId).toBe(adult.classic!.save.activeCharacterId);
  },30000);
});

it('超出旧人物、地点、职业和道路数量上限时全部进入模拟，原档依然可读',()=>{
  const {loader,id,defaultSupernatural}=BUILTIN_ERA_LIST[0];
  const pack=loader();
  const initial=createWorld({seed:'large-branch',eraId:id,presetId:pack.presets[0].id,chaos:'peaceful',
    supernatural:defaultSupernatural},pack);
  const save=skipInfancy(spawnNewborn(initial,pack),pack,{allowGen1:true});
  const hero=save.characters[save.activeCharacterId];
  for (let i=0;i<270;i++) save.characters['copy'+i]={...structuredClone(hero),id:'copy'+i,name:'名'+i,
    occupation:'身份'+i,isPlayerControlled:false};
  for (let i=0;i<140;i++) save.map.locations.push({...save.map.locations[0],id:'new'+i,name:'地'+i});
  for (let i=0;i<140;i++) for (let j=1;j<=4;j++) save.map.roads.push({...save.map.roads[0],
    fromId:'new'+i,toId:'new'+((i+j)%140)});
  const w=loadSnapshot(classicBranch(pack,save));
  expect(Object.keys(w.agents)).toHaveLength(Object.keys(save.characters).length);
  expect(w.rules.roles.length).toBeGreaterThan(256);
  expect(w.rules.roads).toHaveLength(save.map.roads.length);
  expect(w.rules.sites).toHaveLength(save.map.locations.length);
  expect(w.classic!.save.characters.copy269.name).toBe('名269');
});
