import type { Character } from '@/types/character';
import type { PendingRoll, PersonalTraitCard, WorldSave } from '@/types/world';
import { hashSeed } from './prng';

export type InnerVoiceContext =
  | 'near_death'
  | 'combat'
  | 'aftermath'
  | 'trouble'
  | 'quest_active'
  | 'social_rival'
  | 'social_kin'
  | 'retire_ready'
  | 'roll_high_stakes'
  | 'roll_disadvantage'
  | 'routine';

export interface InnerVoiceEntry {
  traitName: string;
  context: InnerVoiceContext;
  line: string;
  formatted: string;
}

type VoiceLexicon = Partial<Record<InnerVoiceContext, string[]>> & { default: string[] };

const BUILTIN_TRAIT_VOICES: Record<string, VoiceLexicon> = {
  多疑: {
    combat: ['盯紧他另一只手，袖口里说不定藏着家伙。'],
    trouble: ['天底下哪有平白了断的旧债？对方多半留了后手。'],
    quest_active: ['这差事看似顺当，越是好赚的银子越要留个心眼。'],
    social_rival: ['他话里绕了三道弯，袖口又沾着外乡泥，莫全信。'],
    aftermath: ['人刚咽气便有双眼睛盯着这里，先收好随身东西。'],
    roll_high_stakes: ['一步踩错便是万丈深渊，再把细节过一遍。'],
    default: ['旁人笑得越热络，越要琢磨他图你身上哪样东西。'],
  },
  豪爽: {
    combat: ['废什么话！痛快打一场，输赢认账便是！'],
    trouble: ['惹上了便担着，皱眉头哪像走江湖的汉子。'],
    quest_active: ['犹豫什么，这趟顺路搭把手，日后江湖好相见！'],
    social_kin: ['自家兄弟何须见外，有难处尽管开口！'],
    retire_ready: ['半生快意恩仇也值了，不如痛痛快快把担子交出去！'],
    default: ['银子挣了便是用来花的，结几个过命朋友比啥都强。'],
  },
  谨慎: {
    combat: ['别贪刀，守稳下盘，耗到他露破绽再出手。'],
    near_death: ['呼吸放慢，心跳一乱这口气就真散了。'],
    trouble: ['急则生乱，先算清手里有多少底牌与退路。'],
    quest_active: ['动手前先把进退路线记熟，切莫一时头热。'],
    roll_disadvantage: ['形势不利，能退半步保命就不算丢人。'],
    default: ['凡事留三分余地，多走一步冤枉路也强过踩空。'],
  },
  鲁莽: {
    combat: ['躲躲闪闪多窝囊，一鼓作气撞开他！'],
    trouble: ['还谈什么条件，掀了桌子看谁先眨眼！'],
    roll_disadvantage: ['管他什么凶险，咬牙冲过去就完事了！'],
    default: ['想东想西天都黑了，先干了再说！'],
  },
  贪财: {
    quest_active: ['这趟酬银倒也凑合，顺手再看看有没有外快可捞。'],
    aftermath: ['斯人已去，值钱物件总不能埋在土里白白糟蹋吧？'],
    trouble: ['要钱不要命的事少干，真赔银子比割肉还疼。'],
    retire_ready: ['账本算明白、家底藏妥当，这辈子也算没白忙活。'],
    default: ['铜板响一声，胜过旁人十句好话。'],
  },
  重义: {
    aftermath: ['入土为安，该立的坟、该托的信，一样不能落。'],
    social_kin: ['受人滴水之恩，眼下便是还情分的时候。'],
    quest_active: ['既已应下人家，便是贴钱也要把事办妥。'],
    combat: ['退后半步？身后还有托付给你的人呢。'],
    default: ['世态凉薄不要紧，咱自己这杆秤不能歪。'],
  },
  冷静: {
    combat: ['他呼吸急了，左肩沉得比右肩低——机会快到了。'],
    near_death: ['疼痛只是皮肉之事，冷静下来还有一线生机。'],
    trouble: ['把恩怨拆开看，每一笔账都有最省力的解法。'],
    default: ['越是喧嚣之地，越容易看清是谁在暗处拨弄丝线。'],
  },
  仁慈: {
    combat: ['能留一手便留一手，刀口见血终归是孽。'],
    aftermath: ['无论生前恩怨如何，替他掩一捧黄土吧。'],
    trouble: ['或许不必逼到鱼死网破，留条活路大家都能喘口气。'],
    default: ['世道已够苦了，力所能及处不妨多伸一把手。'],
  },
  精明: {
    quest_active: ['这活的门道不在明面酬银，而在牵出的那条人脉。'],
    trouble: ['拿银子摆平太亏，找个对他更要紧的筹码换。'],
    default: ['人情往来皆有价码，看懂局势才不吃暗亏。'],
  },
  圆滑: {
    social_rival: ['先顺着他话头递个台阶，心里另有打算便是。'],
    trouble: ['多磕头少说话，风头过了自然好转圜。'],
    default: ['逢人只说三分话，留得青山好下台。'],
  },
  倔强: {
    near_death: ['想叫我就此咽气？门儿都没有！'],
    combat: ['退？我这辈子就不知道退字怎么写。'],
    roll_disadvantage: ['越是难办，我偏要把这口气争回来！'],
    default: ['认准的理，十头牛也拉不回头。'],
  },
  机敏: {
    quest_active: ['墙角那道车辙印不太对劲，顺着它多半能有发现。'],
    aftermath: ['先看衣领与指缝，真相往往藏在没人留意的小地方。'],
    default: ['街边一句闲谈、桌上一次停顿，都是线索。'],
  },
  沉稳: {
    trouble: ['天塌不下来，一件一件理顺便是。'],
    retire_ready: ['看透潮起潮落，是时候归乡泡一壶老茶了。'],
    default: ['心不慌，手便不抖。'],
  },
  孤僻: {
    social_kin: ['人一多就吵得心烦，话说到点子上便好。'],
    retire_ready: ['关起院门听风看雪，终于不必应酬那些虚礼。'],
    default: ['独来独往最省心，少了羁绊也少了软肋。'],
  },
  守礼: {
    aftermath: ['礼数不可废，报官立碑，方对得起天地良心。'],
    social_rival: ['便是针锋相对，也须先把道理占在手里。'],
    default: ['规矩立不住，这世道便乱了套。'],
  },
  野心: {
    quest_active: ['小小委托只是垫脚石，我要的是整座城的眼睛都看过来。'],
    retire_ready: ['退而不隐，留下一段传奇也算不枉此生。'],
    default: ['凭什么他们坐高位，咱只能在台下听响？'],
  },
  记仇: {
    social_rival: ['当年那笔账我可一笔一笔刻在心里呢。'],
    combat: ['新仇旧恨，今日一并算清楚！'],
    default: ['好话会忘，冷眼与亏欠永远忘不了。'],
  },
  心软: {
    aftermath: ['唉……终究是一条人命，替他收殓干净吧。'],
    combat: ['看他狼狈至此，当真下得去重手吗？'],
    default: ['嘴上说着不管，见人落难腿脚还是忍不住往那儿挪。'],
  },
  务实: {
    quest_active: ['少扯虚头巴脑的江湖大义，先把盘缠和退路算准。'],
    default: ['填饱肚子、落袋为安，其余都是锦上添花。'],
  },
  好名: {
    quest_active: ['若把这桩办漂亮了，满街茶客都得念叨我的名号。'],
    retire_ready: ['趁名声最响时急流勇退，书上才写得体面。'],
    default: ['人活一口气，面子比银子还金贵三分。'],
  },
  胆大: {
    combat: ['怕什么，他也不过一副血肉之躯！'],
    roll_high_stakes: ['赌一把大的！成了便一步登天！'],
    default: ['吓大的？越是没人敢去的地方越有门道。'],
  },
  怯懦: {
    combat: ['腿有点发软……要不找个机会先溜吧？'],
    near_death: ['我还没活够啊，谁来拉我一把……'],
    trouble: ['要不花钱消灾算了，别把事情闹大。'],
    default: ['多一事不如少一事，平安到家最要紧。'],
  },
  忠厚: {
    social_kin: ['答应过的话，便是一辈子也得作数。'],
    default: ['宁叫人负我，不教人戳我脊梁骨。'],
  },
  狡黠: {
    social_rival: ['让他先出牌，咱再借力打力给他挖个坑。'],
    trouble: ['硬拼太傻，换个说法就能叫他哑巴吃黄连。'],
    default: ['实话掺三分假，才最叫人摸不着底。'],
  },
  直率: {
    social_rival: ['有话直说，绕什么弯子，真腻味！'],
    default: ['心里怎么想嘴上就怎么说，藏着掖着憋得慌。'],
  },
  暴躁: {
    combat: ['还啰嗦个屁，吃我这一击！'],
    trouble: ['天天这么憋屈，真想直接找上门算账！'],
    default: ['谁再拿话阴阳怪气，别怪咱翻脸不认人。'],
  },
  勤勉: {
    quest_active: ['多跑两趟、多问几人，功夫到了事自然成。'],
    default: ['天道酬勤，多攒一分力气便多一分底气。'],
  },
  嗜酒: {
    retire_ready: ['退下来每天二两浊酒配碟茴香豆，神仙也不换！'],
    default: ['这事办完，定要去街角酒肆整两壶压压惊。'],
  },
  风雅: {
    retire_ready: ['窗前种几竿修竹，得闲写几笔旧事，足矣。'],
    default: ['俗世纷扰里，也得留一双看风月的眼睛。'],
  },
  敬畏: {
    near_death: ['冥冥之中自有定数，但愿祖宗保佑渡过此劫。'],
    default: ['暗夜里莫乱说话，天地间总有咱摸不透的规矩。'],
  },
  老成: {
    retire_ready: ['年轻人风头正健，咱这把老骨头该腾地方喽。'],
    default: ['走过的桥比你走过的路还多，急什么。'],
  },
};

const CONTEXT_AFFINITY: Record<string, InnerVoiceContext[]> = {
  多疑: ['social_rival', 'quest_active', 'trouble', 'aftermath'],
  豪爽: ['combat', 'social_kin', 'retire_ready', 'quest_active'],
  谨慎: ['near_death', 'roll_disadvantage', 'trouble', 'combat'],
  鲁莽: ['combat', 'trouble', 'roll_disadvantage'],
  贪财: ['aftermath', 'quest_active', 'trouble'],
  重义: ['aftermath', 'social_kin', 'quest_active'],
  冷静: ['combat', 'near_death', 'trouble'],
  仁慈: ['aftermath', 'combat', 'trouble'],
  倔强: ['near_death', 'roll_disadvantage', 'combat'],
  机敏: ['quest_active', 'aftermath', 'roll_high_stakes'],
  好名: ['retire_ready', 'quest_active'],
  孤僻: ['retire_ready', 'social_kin'],
  沉稳: ['retire_ready', 'trouble'],
  胆大: ['roll_high_stakes', 'combat'],
  怯懦: ['combat', 'near_death', 'trouble'],
};

const TRAIT_ALIASES: Record<string, string> = {
  机警: '机敏',
  仁厚: '仁慈',
  急躁: '暴躁',
  厚道: '忠厚',
};

function resolveBuiltinVoice(traitName: string): VoiceLexicon | undefined {
  return BUILTIN_TRAIT_VOICES[traitName] ?? BUILTIN_TRAIT_VOICES[TRAIT_ALIASES[traitName] ?? ''];
}

function detectSceneContext(save: WorldSave, pc: Character): InnerVoiceContext {
  if (save.pendingRoll?.purpose === 'near_death' || pc.hp <= Math.max(2, Math.floor(pc.maxHp * 0.25))) {
    return 'near_death';
  }
  if (save.phase === 'combat') return 'combat';
  if (save.phase === 'aftermath') return 'aftermath';
  if (save.activeTroubleCrisis) return 'trouble';

  if (save.activeQuests.some((q) => q.status === 'active')) {
    return 'quest_active';
  }
  const hasHostileHere = Object.values(save.characters).some(
    (c) =>
      c.status === 'alive' &&
      !c.isPlayerControlled &&
      c.locationId === pc.locationId &&
      pc.relationships.some(
        (r) => r.targetId === c.id && (r.type === 'rival' || r.type === 'creditor' || r.affinity <= -20),
      ),
  );
  if (hasHostileHere) return 'social_rival';
  const age = save.year - pc.birthYear;
  if (age >= 55 || (pc.wish?.completed && age >= 45)) {
    return 'retire_ready';
  }
  const hasKinHere = Object.values(save.characters).some(
    (c) =>
      c.status === 'alive' &&
      !c.isPlayerControlled &&
      c.locationId === pc.locationId &&
      pc.relationships.some(
        (r) =>
          r.targetId === c.id &&
          (['spouse', 'sworn', 'apprentice', 'mentor', 'child', 'parent'].includes(r.type) ||
            r.affinity >= 55),
      ),
  );
  if (hasKinHere) return 'social_kin';
  return 'routine';
}

function findTraitCard(save: WorldSave, pcId: string, traitName: string): PersonalTraitCard | undefined {
  const all = save.traitCards ?? [];
  return (
    all.find((c) => c.name === traitName && c.characterId === pcId) ??
    all.find((c) => c.name === traitName && !c.characterId)
  );
}

function buildFallbackWhisper(traitName: string, card: PersonalTraitCard | undefined, ctx: InnerVoiceContext): string {
  const guide = card?.behaviorGuide?.trim();
  if (guide) {
    const snippet = guide.replace(/[。！；]+$/, '').slice(0, 32);
    return `别忘了你的本性——${snippet}。`;
  }
  const summary = card?.summary?.trim();
  if (summary) {
    const snippet = summary.replace(/[。！；]+$/, '').slice(0, 28);
    return `心中隐隐一动：${snippet}。`;
  }
  if (ctx === 'combat') return `凭你向来「${traitName}」的性子，此刻该怎么出招已明了。`;
  if (ctx === 'near_death') return `迷糊之间，只有「${traitName}」那股执念还拖着你不肯撒手。`;
  return `心底泛起一念：且按「${traitName}」的本心行事吧。`;
}

function pickTraitForContext(
  traits: string[],
  ctx: InnerVoiceContext,
  seedStr: string,
): string {
  const scored = traits.map((traitName, idx) => {
    const lex = resolveBuiltinVoice(traitName);
    const canon = TRAIT_ALIASES[traitName] ?? traitName;
    let score = lex ? 2 : 0;
    if (lex?.[ctx]?.length) score += 6;
    if (CONTEXT_AFFINITY[canon]?.includes(ctx)) score += 4;
    // Slight deterministic jitter so different scenes cycle between traits naturally
    const jitter = hashSeed(`${seedStr}:${traitName}:${idx}`) % 4;
    return { traitName, score: score + jitter };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored[0].traitName;
}

function pickLineForTrait(
  save: WorldSave,
  pcId: string,
  traitName: string,
  ctx: InnerVoiceContext,
  seedStr: string,
): string {
  const lex = resolveBuiltinVoice(traitName);
  if (lex) {
    const pool = lex[ctx] ?? lex.default;
    if (pool && pool.length > 0) {
      return pool[hashSeed(`${seedStr}:line:${traitName}`) % pool.length];
    }
  }
  const card = findTraitCard(save, pcId, traitName);
  return buildFallbackWhisper(traitName, card, ctx);
}

/**
 * Pure, read-only Disco Elysium-style inner voice generator for the current scene.
 * Never mutates `save.rngState`.
 */
export function getSceneInnerVoice(
  save: WorldSave,
  overrideContext?: InnerVoiceContext,
): InnerVoiceEntry | null {
  const pc = save.characters[save.activeCharacterId];
  if (!pc || pc.status !== 'alive') return null;
  const cleanTraits = pc.traits.map((t) => t.trim()).filter(Boolean);
  if (cleanTraits.length === 0) return null;
  const ctx = overrideContext ?? detectSceneContext(save, pc);
  const seedStr = `${save.id}:${save.year}:${save.dayOfYear}:${save.phase}:${pc.locationId}:${save.narrativeLog.length}:${save.lastResolvedRoll?.rollId ?? ''}`;
  const traitName = pickTraitForContext(cleanTraits, ctx, seedStr);
  const line = pickLineForTrait(save, pc.id, traitName, ctx, seedStr);
  return {
    traitName,
    context: ctx,
    line,
    formatted: `【${traitName}】${line}`,
  };
}

/**
 * Pure, read-only inner voice tied to a pending roll confirmation bar.
 */
export function getRollInnerVoice(
  save: WorldSave,
  pendingRoll: PendingRoll,
): InnerVoiceEntry | null {
  const pc = save.characters[save.activeCharacterId];
  if (!pc || pc.status !== 'alive') return null;
  const cleanTraits = pc.traits.map((t) => t.trim()).filter(Boolean);
  if (cleanTraits.length === 0) return null;
  let ctx: InnerVoiceContext = 'roll_high_stakes';
  if (pendingRoll.purpose === 'near_death' || pendingRoll.purpose === 'longevity') ctx = 'near_death';
  else if (pendingRoll.purpose === 'combat') ctx = 'combat';
  else if (pendingRoll.rollMode === 'disadvantage') ctx = 'roll_disadvantage';
  else if (pendingRoll.contested) ctx = 'social_rival';
  else if (pendingRoll.dc <= 12) ctx = detectSceneContext(save, pc);

  const seedStr = `${save.id}:roll:${pendingRoll.rollId}:${pendingRoll.tier}`;
  const traitName = pickTraitForContext(cleanTraits, ctx, seedStr);
  const line = pickLineForTrait(save, pc.id, traitName, ctx, seedStr);
  return {
    traitName,
    context: ctx,
    line,
    formatted: `【${traitName}】${line}`,
  };
}
