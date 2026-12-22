import type { EraPack, WorldEventEntry } from '@/types/era';
import type { RollTier, WorldDomain } from '@/types/world';
import { validateEraPack } from '@/data/eraPackSchema';

const DOMAINS: WorldDomain[] = ['weather', 'war', 'wildlife', 'health'];
const TIERS: RollTier[] = ['crit_failure', 'failure', 'success', 'crit_success'];

function buildMinimalEvents(): WorldEventEntry[] {
  const list: WorldEventEntry[] = [];
  for (const domain of DOMAINS) {
    for (const tier of TIERS) {
      const effects: WorldEventEntry['effects'] = {};
      if (domain === 'weather' && tier === 'crit_failure') {
        effects.wealthDelta = -1;
        effects.addFlag = 'famine';
      } else if (domain === 'war' && tier === 'crit_failure') {
        effects.wealthDelta = -1;
        effects.addFlag = 'war_conscription';
      } else if (domain === 'health' && tier === 'crit_failure') {
        effects.hpDelta = -3;
        effects.addScar = { name: '幼年寒疾旧根', maxHpPenalty: 2 };
      } else if (domain === 'wildlife' && (tier === 'failure' || tier === 'crit_failure')) {
        effects.hpDelta = -2;
        effects.spawnCombat = { enemyName: '饥饿山狼', enemyHp: 9, enemyAttack: 2, enemyDefense: 11 };
      } else if (tier === 'crit_success') {
        effects.wealthDelta = 1;
        effects.moneyDelta = 35;
        effects.reputationDelta = 5;
      } else if (tier === 'success') {
        effects.moneyDelta = 15;
      }

      list.push({
        id: `fix_${domain}_${tier}`,
        domain,
        tier,
        phases: ['infancy', 'adult', 'reincarnation'],
        title: `${domain}-${tier}测试事件`,
        text: `【测试】${domain} 领域发生了 ${tier} 级别的变化。`,
        factSummary: `${domain} 发生 ${tier} 变故。`,
        effects,
      });
    }
  }
  // Add one reincarnation-specific event
  list.push({
    id: 'fix_reincarnation_rumor',
    domain: 'war',
    tier: 'success',
    phases: ['reincarnation'],
    title: '故老谈旧事',
    text: '乡间老卒闲谈时提起了前世留下的名姓与旧坟，你在摇篮边模模糊糊记住了那段往事。',
    factSummary: '乡间传扬起前世旧事。',
    effects: { reputationDelta: 5, addFlag: 'heard_predecessor' },
  });
  return list;
}

const RAW_FIXTURE: EraPack = {
  id: 'ancient',
  name: '古代（最小夹具）',
  description: '用于规则引擎与早期界面联调的最小古代骨架。',
  startYear: 210,
  presets: [
    {
      id: 'stable_county',
      name: '安稳州县',
      tagline: '承平未久，暗流潜伏于市井与官署之间',
      dynastyName: '大梁',
      regionName: '清河郡',
      summary: '承平三十余年，清河郡商旅往来不绝，然河工银两与乡绅田赋隐有罅隙。',
      factions: ['清河州衙', '漕帮盐商', '乡绅宗族'],
      customs: '重宗族信义，官府税役严明，行商夜不宿荒庙。',
      rumors: ['听说北渡口沉了一船官盐，州衙正暗查经手人。'],
      defaultChaos: 'peaceful',
    },
  ],
  surnames: ['沈', '林', '周', '陆', '陈', '许', '韩', '宋', '赵', '温'],
  givenNamesMale: ['青', '远', '安', '明', '舟', '衡', '川', '宁'],
  givenNamesFemale: ['宁', '霜', '禾', '婉', '清', '月', '棠', '芷'],
  occupationsByClass: {
    destitute: ['脚夫', '乞丐', '打柴人'],
    peasant: ['佃农', '渔户', '猎户'],
    artisan: ['铁匠', '木匠', '郎中'],
    scholar: ['塾师', '抄书吏', '账房'],
    merchant: ['货郎', '盐商', '客栈掌柜'],
    gentry: ['乡绅', '典史', '族长'],
  },
  traits: ['沉稳', '倔强', '机警', '重义', '多疑', '节俭'],
  goals: ['攒钱置田', '寻回失散亲人', '清偿旧债', '扬名一郡'],
  secrets: ['曾私藏过官府通缉犯', '年轻时欠下一笔黑债', '知道荒庙地下埋着旧银', '隐瞒了真实家世'],
  appearances: ['眉目清朗，衣衫洗得发白', '皮肤黝黑，双手满是老茧', '身形清瘦，眼神颇为机警', '面容和善，鬓角已生微霜'],
  settlementNames: {
    city: ['清河城'],
    town: ['青石镇', '柳渡镇'],
    village: ['杏花村'],
    wilderness: ['黑松林', '断碑岭', '芦苇渡', '旧盐场', '白骨坡'],
  },
  heirlooms: [
    { name: '半枚铜佩', category: 'heirloom', value: 25, description: '边缘磨得发亮的旧铜佩，刻着模糊族徽。' },
    { name: '褪色家书', category: 'heirloom', value: 10, description: '墨迹斑驳的书信，记着一桩未了旧事。' },
  ],
  shopItems: [
    { name: '金疮药', category: 'medicine', value: 30, description: '外敷止血，可助疗伤。' },
    { name: '干粮包', category: 'tool', value: 15, description: '赶路必备，耐存放。' },
  ],
  wishTemplates: [
    { id: 'wish_kin', kind: 'find_kin', title: '寻回被征走的亲人', description: '打听并查明乱世中失散亲人的下落。', triggerFlag: 'war_conscription' },
    { id: 'wish_wealth', kind: 'wealth', title: '攒足家资安身立命', description: '手头积攒足 350 钱，让家中不再受冻挨饿。', targetAmount: 350 },
    { id: 'wish_renown', kind: 'renown', title: '在郡中博得清名', description: '行侠仗义或解人急难，令名声达到 30 以上。', targetAmount: 30 },
  ],
  worldEvents: buildMinimalEvents(),
  questArchetypes: [
    {
      id: 'q_delivery',
      archetype: '送货',
      titleTemplate: '急送密匣往{target}',
      summaryTemplate: '{giver}托你将一只封蜡木匣送至{target}，沿途须防宵小窥伺。',
      hookPreference: ['close_npc', 'background', 'wish'],
      rewardMoney: 160,
      rewardReputation: 10,
      rewardSkill: 'survival',
      legacyHookTitle: '未送达的封蜡木匣',
      legacyHookSummary: '前人临终前仍惦念着那只未能送抵的木匣，或许有人还在苦等消息。',
      stages: [
        {
          id: 's1',
          title: '整装启程',
          description: '你接过沉甸甸的封蜡木匣，出城前需决定路线与打点方式。',
          locationHint: 'current',
          options: [
            {
              id: 's1_route',
              label: '查探小道避开盘查',
              attribute: 'mind',
              skill: 'perception',
              difficulty: 'normal',
              outcomes: {
                crit_success: { text: '你一眼识破城门暗哨，绕走秘径还顺手省下过路费。', nextStageId: 's2', moneyDelta: 20, days: 1, grantSkillExp: 'perception' },
                success: { text: '你稳妥规划了路线，顺利出了城门。', nextStageId: 's2', days: 1 },
                failure: { text: '盘查耽搁了半日，你不得不塞了些茶水钱才脱身。', nextStageId: 's2', moneyDelta: -20, days: 2 },
                crit_failure: { text: '城门差役扣留盘问，推搡间你受了点皮外伤还破了财。', nextStageId: 's2', moneyDelta: -35, hpDelta: -3, days: 2 },
              },
            },
            {
              id: 's1_bribe',
              label: '与守门脚夫攀谈探风声',
              attribute: 'charm',
              skill: 'persuasion',
              difficulty: 'easy',
              outcomes: {
                crit_success: { text: '脚夫对你颇有好感，主动指点了一段近路。', nextStageId: 's2', days: 1, grantSkillExp: 'persuasion' },
                success: { text: '打听到沿途无大碍，你安心上路。', nextStageId: 's2', days: 1 },
                failure: { text: '对方口风甚紧，白白耽搁了一天功夫。', nextStageId: 's2', days: 2 },
                crit_failure: { text: '话赶话惹恼了巡丁，被驱赶着狼狈离城。', nextStageId: 's2', reputationDelta: -5, days: 2 },
              },
            },
          ],
        },
        {
          id: 's2',
          title: '荒道遇阻',
          description: '行至半途林荫道，两名蒙面汉子横刀拦路，目光死死盯着你的木匣。',
          locationHint: 'wilderness',
          options: [
            {
              id: 's2_fight',
              label: '拔刀硬闯',
              attribute: 'physique',
              skill: 'combat',
              difficulty: 'normal',
              outcomes: {
                crit_success: { text: '你先声夺人一击震退歹人，护着木匣扬长而去。', nextStageId: 's3', reputationDelta: 5, days: 1, grantSkillExp: 'combat' },
                success: { text: '一番短兵相接后歹人见占不到便宜，退入林中。', nextStageId: 's3', hpDelta: -2, days: 1 },
                failure: { text: '你负伤突围，虽保住木匣却消耗颇大。', nextStageId: 's3', hpDelta: -5, days: 2 },
                crit_failure: { text: '歹人蜂拥而上，形势危急，只能拼死一搏！', nextStageId: 's3', hpDelta: -4, triggerCombat: { enemyName: '拦路劫匪', enemyHp: 10, enemyAttack: 2, enemyDefense: 12 }, days: 1 },
              },
            },
            {
              id: 's2_stealth',
              label: '借林影潜行脱身',
              attribute: 'agility',
              skill: 'stealth',
              difficulty: 'normal',
              outcomes: {
                crit_success: { text: '你身形如狸猫般绕过埋伏，歹人浑然不觉。', nextStageId: 's3', days: 1, grantSkillExp: 'stealth' },
                success: { text: '趁着风吹草动，你悄然滑过山坡甩开了他们。', nextStageId: 's3', days: 1 },
                failure: { text: '脚下枯枝作响，你仓皇奔逃擦伤了腿脚。', nextStageId: 's3', hpDelta: -3, days: 2 },
                crit_failure: { text: '行踪败露，你被一脚踹下土坡，只得舍财买命才保住木匣。', nextStageId: 's3', hpDelta: -5, moneyDelta: -30, days: 2 },
              },
            },
          ],
        },
        {
          id: 's3',
          title: '交割验封',
          description: '终于抵达约定地点，收件人审视着封蜡，眼神狐疑。',
          locationHint: 'other_settlement',
          options: [
            {
              id: 's3_handover',
              label: '按规矩验封交割',
              attribute: 'charm',
              skill: 'trade',
              difficulty: 'easy',
              outcomes: {
                crit_success: { text: '封蜡完好无损，收件人大喜，额外多赏了你一笔脚力钱。', nextStageId: 'COMPLETE', moneyDelta: 50, reputationDelta: 5, days: 1, addFact: '一桩密匣押送圆满完成，信誉传开。' },
                success: { text: '验封无误，收件人痛快结清酬劳。', nextStageId: 'COMPLETE', days: 1, addFact: '密匣如期送达。' },
                failure: { text: '封蜡微裂惹来质疑，对方克扣了部分酬银才肯收下。', nextStageId: 'COMPLETE', moneyDelta: -40, days: 1, addFact: '密匣虽到但封蜡受损，委托人颇有微词。' },
                crit_failure: { text: '收件人认定被人动过手脚，怒而拒付尾款，此事闹得颇不体面。', nextStageId: 'FAIL', reputationDelta: -10, days: 1, addFact: '密匣交割生变，双方不欢而散。' },
              },
            },
            {
              id: 's3_inspect',
              label: '细察对方神色谨防黑吃黑',
              attribute: 'mind',
              skill: 'perception',
              difficulty: 'normal',
              outcomes: {
                crit_success: { text: '你抢先识破对方藏在屏风后的打手，亮出底牌反压一头，顺利拿足银两。', nextStageId: 'COMPLETE', moneyDelta: 40, reputationDelta: 10, days: 1, grantSkillExp: 'perception' },
                success: { text: '你步步为营，稳妥完成交割并全身而退。', nextStageId: 'COMPLETE', days: 1 },
                failure: { text: '疑神疑鬼拖延了时辰，对方冷着脸减了些赏钱。', nextStageId: 'COMPLETE', moneyDelta: -30, days: 1 },
                crit_failure: { text: '你当场质问惹恼收件人，木匣被强行夺走，自己还挨了一顿闷棍。', nextStageId: 'FAIL', hpDelta: -4, reputationDelta: -8, days: 1 },
              },
            },
          ],
        },
      ],
    },
  ],
  infancyChoices: [
    {
      round: 3,
      prompt: '你渐渐记事，家门外流言四起，你更愿把心思放在哪一处？',
      options: [
        { id: 'c3_watch', label: '留心天时收成，跟着大人打理生计', domain: 'weather' },
        { id: 'c3_train', label: '在山野村口奔跑捉虫，磨炼筋骨', domain: 'health' },
      ],
    },
    {
      round: 4,
      prompt: '将近及笄/加冠之年，风波渐起，你决定如何自处？',
      options: [
        { id: 'c4_war', label: '打探外间兵戈消息，早做筹谋', domain: 'war' },
        { id: 'c4_wild', label: '随猎户山民出入林野，学些求生本事', domain: 'wildlife' },
      ],
    },
  ],
  styleGuide: {
    tone: '白话古风，克制写实，忌网文浮夸词',
    currencyUnit: '钱',
    legendDriftTemplates: [
      '多年后茶馆说书人提起此事，已传得神乎其神：{text}',
      '光阴流转，老辈人口中的旧闻渐已走样，有人说：{text}，也有人摇头称另有隐情。',
    ],
  },
};

export function createFixtureEraPack(): EraPack {
  return validateEraPack(RAW_FIXTURE);
}
