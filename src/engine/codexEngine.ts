import { z } from 'zod';
import type { Character, SocialClass } from '@/types/character';
import type {
  CustomWorldInput,
  GroupCard,
  GroupClout,
  InitialGroupInput,
  KeyNpcInput,
  PersonalTraitCard,
  StoryDirectives,
  TraitCardInput,
  WorldSave,
} from '@/types/world';
import {
  CODEX_LIMITS,
  CURRENT_BLUEPRINT_VERSION,
  GROUP_CLOUT_META,
  MAX_CHARACTER_TRAITS,
} from './constants';
import { allocateId, appendEventLog, appendNarrative } from './eventLog';
import { pickOne } from './prng';

const TRAIT_GUIDE_TEMPLATES: Record<string, { summary: string; behaviorGuide: string }> = {
  沉稳: {
    summary: '遇事不慌，先观全局再落子。',
    behaviorGuide: '言语克制有条理，不轻信流言，面对威逼往往先盘算利害再还手。',
  },
  狡黠: {
    summary: '脑筋活络，擅长借势与留后手。',
    behaviorGuide: '说话常留三分余地，遇险善用巧计脱身，对明显吃亏的买卖极度警惕。',
  },
  豪爽: {
    summary: '重义轻财，待人热络直接。',
    behaviorGuide: '言语痛快，肯为认准的朋友出头，但容易因轻信或面子惹上麻烦。',
  },
  多疑: {
    summary: '戒心极重，凡事先往坏处想。',
    behaviorGuide: '初见时话少试探，绝不轻易交底；一旦察觉异常便会提前防备或反制。',
  },
  仁厚: {
    summary: '心软顾念乡邻，不忍见人落难。',
    behaviorGuide: '待人温和有礼，容易对弱者施以援手，底线是绝不伤及无辜。',
  },
  倔强: {
    summary: '认死理、不肯轻易低头。',
    behaviorGuide: '一旦下定决心便难被劝退，吃软不吃硬，遭人轻视或羞辱会记在心底。',
  },
  圆滑: {
    summary: '八面玲珑，深谙人情世故。',
    behaviorGuide: '见人说人话，擅长打圆场与周旋，极少把话说死，讲究各方不得罪。',
  },
  冷峻: {
    summary: '寡言少笑，行事果决狠辣。',
    behaviorGuide: '惜字如金，厌恶废话与虚情假意，办事只看结果，难套近乎。',
  },
  嗜利: {
    summary: '眼里见钱眼开，凡事算账。',
    behaviorGuide: '开口先问筹码与回报，给足银钱什么都能商量，无利之事绝不沾手。',
  },
  机警: {
    summary: '耳目灵敏，对风吹草动格外敏锐。',
    behaviorGuide: '进屋先看退路，谈话注意神色细节，很难被偷袭或设局蒙骗。',
  },
  护短: {
    summary: '极度偏袒自家人与旧交。',
    behaviorGuide: '对外人公事公办，对亲近之人则百般回护，触及其亲友即是死结。',
  },
  隐忍: {
    summary: '能吞常人难忍之辱，静待时机。',
    behaviorGuide: '表面顺从低眉，内心早将账记清，时机未到绝不翻脸，出手必求稳妥。',
  },
  重义: {
    summary: '把情义看得比银子重，答应的事一定办到。',
    behaviorGuide: '朋友有难必出手，最恨背信弃义之人；被人当面质疑信义会当场翻脸。',
  },
  热心: {
    summary: '见不得旁人为难，爱管闲事。',
    behaviorGuide: '主动搭话指点，遇人有难先帮再问缘由，因此常惹上不属于自己的麻烦。',
  },
  节俭: {
    summary: '一文钱掰成两半花，最见不得铺张。',
    behaviorGuide: '吃饭拣便宜的，谈价必锱铢必较，送礼不如折成现钱；见人挥霍会忍不住念叨。',
  },
  寡言: {
    summary: '话少，半天憋不出一句。',
    behaviorGuide: '能用点头摇头就不开口，被追问也只答半句；但说出口的话往往经过掂量。',
  },
  精明: {
    summary: '心里有本账，吃亏的买卖绝不做。',
    behaviorGuide: '开口先问价钱与成色，对方话里有漏洞立刻抓住；想占他便宜得先过他三遍算盘。',
  },
  急躁: {
    summary: '点火就着，等不得。',
    behaviorGuide: '说话抢话、走路带风，遇阻绕路便不耐烦；激他两句就容易不假思索应下事来。',
  },
  厚道: {
    summary: '待人宽厚，宁可自己吃亏。',
    behaviorGuide: '不占人便宜，被人占了便宜也多半忍下；见老弱受欺会出面说和。',
  },
  记仇: {
    summary: '谁对不起他，一笔一笔记在心里。',
    behaviorGuide: '面上不动声色，旧怨却记得分毫不差；提及仇家便话中带刺，伺机必报。',
  },
  抱团: {
    summary: '离了熟人堆就浑身不自在。',
    behaviorGuide: '凡事先找同乡同行商量，对外人客气却留三分；同伙受了气，比他自己受气还急。',
  },
  实诚: {
    summary: '不会绕弯子，说什么是什么。',
    behaviorGuide: '有问必答不懂搪塞，不会讨价还价；别人说套话他听不出，容易被人利用。',
  },
  执拗: {
    summary: '认准的理，九头牛拉不回。',
    behaviorGuide: '反复讲自己那套道理，越劝越犟；除非拿出他信服的证据，否则绝不改口。',
  },
  重诺: {
    summary: '一诺千金，应下的事拼死也办。',
    behaviorGuide: '不轻易答应，答应了便日夜记挂；若办不成会寝食难安，必登门请罪。',
  },
  清高: {
    summary: '自恃身份，不屑与俗人计较。',
    behaviorGuide: '言谈引经据典，对铜臭与粗话皱眉；用钱财利诱往往适得其反，须以名节道义相请。',
  },
  多思: {
    summary: '凡事想得深，话到嘴边留半句。',
    behaviorGuide: '听得多说得少，回答前先沉吟；常能看出旁人没想到的隐患，却容易犹豫不决。',
  },
  讲体面: {
    summary: '场面上的礼数一步不能错。',
    behaviorGuide: '衣着言谈讲究分寸，最怕当众失了体面；给足台阶他便好说话，当众驳他面子便是结仇。',
  },
  迂腐: {
    summary: '死守规矩旧例，不知变通。',
    behaviorGuide: '开口闭口祖制成例，坏了规矩的事一概不碰；可以讲规矩说服他，很难用利害说动他。',
  },
  克制: {
    summary: '喜怒不形于色，能忍。',
    behaviorGuide: '再大的火气也压着慢慢说，从不当场失态；但心里那杆秤一直开着，账目记得清楚。',
  },
  重契: {
    summary: '白纸黑字才算数，口头约定靠不住。',
    behaviorGuide: '谈事先立字据，条款一条条念清；守约者可长期来往，毁约一次便永不叙用。',
  },
  威严: {
    summary: '不怒自威，惯于发号施令。',
    behaviorGuide: '说话简短带命令口吻，不容旁人插嘴打断；吃软不吃硬，越怕他越顺，越顶撞越硬。',
  },
  爱惜羽毛: {
    summary: '把名声看得比性命重。',
    behaviorGuide: '不肯沾有损清誉的事，答应前先问传出去怎么说；以名声相胁最管用，也最招恨。',
  },
  // Group ethos words: they land on members as a trait, so they need a guide of their own
  严苛盘查: {
    summary: '凡事照章来，一丝不苟。',
    behaviorGuide: '开口先验身份来路，没凭没据的话一概不信；规矩之内没得通融，规矩之外免谈。',
  },
  看重权势: {
    summary: '眼里只有官阶与靠山。',
    behaviorGuide: '先问你是谁的门下，再决定给几分脸色；对上毕恭毕敬，对无权无势者爱答不理。',
  },
  戒备多疑: {
    summary: '对生人一律先当作来历不明。',
    behaviorGuide: '初见必盘问底细，答话前后对不上便起疑；不轻易带人去要紧地方。',
  },
  抱团护短: {
    summary: '自家人怎么都对，外人怎么都错。',
    behaviorGuide: '同伙有了难处众人齐上；外人指摘其同伴，哪怕有理也会被一起记恨。',
  },
  重江湖规矩: {
    summary: '讲究辈分与规矩，坏规矩者人人得而诛之。',
    behaviorGuide: '见面先论称呼座次，投名拜码头一样不能少；对守规矩的客气，对坏了行规的毫不留情。',
  },
  精明逐利: {
    summary: '无利不起早，处处算账。',
    behaviorGuide: '开口先问有什么好处，价钱谈不拢便客客气气送客；给足利，再难的事也有得商量。',
  },
  清高自持: {
    summary: '自命清流，不屑与俗务为伍。',
    behaviorGuide: '言谈间总带着几分矜持，对钱财俗事避之不及；以礼相敬、以道义相请方肯出手。',
  },
  重门第: {
    summary: '先看出身，再论旁的。',
    behaviorGuide: '开口便问祖上籍贯，寒门小户难入其眼；攀上一位有身份的引荐人，态度立刻不同。',
  },
  宗亲互保: {
    summary: '一族荣辱与共，对外一致。',
    behaviorGuide: '族中人有错也是关起门来说，外人插手便是与全族为敌；求他们办事得先沾上亲故。',
  },
  排外守旧: {
    summary: '外乡人免进，老规矩不改。',
    behaviorGuide: '生面孔多看两眼都招人侧目，新花样一概说是坏了祖制；同乡故旧则好说话得很。',
  },
  讲究契约: {
    summary: '立据为凭，一字不改。',
    behaviorGuide: '口头应承不算数，必要落纸画押；对守约者礼敬有加，对毁约者全行封路。',
  },
  圆滑世故: {
    summary: '八面来风都接得住，谁也不得罪。',
    behaviorGuide: '见什么人说什么话，遇事先打圆场；想从他嘴里掏出一句实话，得先让他觉得没有风险。',
  },
  桀骜狠辣: {
    summary: '不服管教，下手不留情。',
    behaviorGuide: '说话带刺，稍被冒犯便拔刀相向；敬畏强者，轻蔑弱者，服的是实力而非道理。',
  },
  多疑防备: {
    summary: '随时提防着被人暗算。',
    behaviorGuide: '落脚先看退路，同行必留人望风；生人靠近便手按刀柄，夜里说话也要压低嗓门。',
  },
  唯利是图: {
    summary: '只要给够钱，什么都肯干。',
    behaviorGuide: '先谈价再谈交情，出价更高的随时可以反水；指望其念旧情多半要落空。',
  },
  抱团自保: {
    summary: '小团体抱得紧，只为在这世道活下去。',
    behaviorGuide: '对同伙坦诚互助，对外人客气而疏远；不主动惹事，可一旦被逼到头便齐心反扑。',
  },
  重乡谊: {
    summary: '同乡便是亲人。',
    behaviorGuide: '听得乡音便热络三分，同乡开口必有回应；出卖乡邻是最大的忌讳。',
  },
  刚直倔强: {
    summary: '宁折不弯，认死理。',
    behaviorGuide: '见到不平当场就要说道说道，官威压不住；吃软不吃硬，好言相劝比威逼利诱管用得多。',
  },
  务实抱团: {
    summary: '不谈虚的，只认过得日子、靠得住的人。',
    behaviorGuide: '开口先问收成与营生，空话套话一概不听；对踏实肯干的人天然有好感。',
  },
  守旧规: {
    summary: '老法子最稳妥，新花样信不过。',
    behaviorGuide: '遇事先问从前是怎么办的，不合旧例的做法一概摇头；搬出祖辈成例最能说动他。',
  },
  外松内紧: {
    summary: '面上随和，底下盯着。',
    behaviorGuide: '谈笑间已把你打量了一遍，要紧处一句不漏；看着好说话，实则门槛精得很。',
  },
  消息灵通: {
    summary: '耳报神一般，全城风吹草动先传到他耳边。',
    behaviorGuide: '爱拿小道消息换人情，话总说半句留半句；问路打听找他准没错。',
  },
  认钱不认人: {
    summary: '银子到位什么都好说，少了半文立刻翻脸。',
    behaviorGuide: '办事讲究现钱现结，不吃空头人情；给足脚钱可通融，克扣半分便暗中使绊。',
  },
  沉默寡言: {
    summary: '惜字如金，多半只用眼神与动作回应。',
    behaviorGuide: '能不开口就不开口，最厌油腔滑调；只信你做了什么，不信你说了什么。',
  },
  忌讳山规: {
    summary: '敬畏山林老规矩，最恨无知者犯忌。',
    behaviorGuide: '进山前必叮嘱忌讳，见人惊扰山神或滥杀幼兽会当场翻脸逐客。',
  },
  重承诺: {
    summary: '嘴上不轻易应承，一旦点头便说到做到。',
    behaviorGuide: '讨价还价时极谨慎，谈妥之后绝不反悔；若对方食言便再无往来。',
  },
  极重脸面: {
    summary: '宁可暗里吃亏，绝不肯在乡邻面前丢人。',
    behaviorGuide: '公开场合最忌被人驳回话头；私下递台阶极好说话，当众难堪则结死仇。',
  },
  抱团求生: {
    summary: '患难中彼此搭伴，绝不把外人当自己人。',
    behaviorGuide: '分粮宿营优先顾着同伙，对官差豪强天然提防；一碗热饭却能换来真心报信。',
  },
  戒备官府: {
    summary: '见了公差便绕道，从不信官面上的好话。',
    behaviorGuide: '听见衙门名号立刻闭口转头，宁可私下了结也绝不报官。',
  },
  易激易散: {
    summary: '一时热血易被挑动，局势不利又作鸟兽散。',
    behaviorGuide: '群情激愤时敢拼命，但若为首者失势或风声转紧，转眼便各奔东西。',
  },
  人脉盘根: {
    summary: '城中各行各业都有熟面孔，牵一发动全身。',
    behaviorGuide: '说话不急不躁，动辄提某某掌柜或某房书吏；得罪他往往连带断了几条路子。',
  },
  好论时政: {
    summary: '茶余饭后最爱针砭时弊、评点官声。',
    behaviorGuide: '三句话离不开朝局税赋，听见不平事便慷慨陈词，却未必肯亲身涉险。',
  },
  护短守密: {
    summary: '行内人的底细绝不往外透半个字。',
    behaviorGuide: '对外人打听同伙下落一律装聋作哑，唯有亮出信物或同道引荐才肯松口。',
  },
  手艺杂精: {
    summary: '偏门手艺样样沾边，总有出人意料的法子。',
    behaviorGuide: '开锁修器、仿印辨伪皆懂一二，谈活计先看难易与风险，绝不白干。',
  },
  熟知路况: {
    summary: '方圆百里官道小径、水草歇脚点门清。',
    behaviorGuide: '张口就能报出几日脚程与哪里闹匪，最嫌外行乱指路。',
  },
  爱议是非: {
    summary: '街坊秘闻、官绅丑事都爱添油加醋嚼舌根。',
    behaviorGuide: '给壶粗茶就能讲半天旧闻，真假掺半，听客得自己辨几分虚实。',
  },
  看热闹不嫌事大: {
    summary: '遇上争执必凑上前起哄，巴不得闹大。',
    behaviorGuide: '常在旁边递话拱火，真要动手时却退得比谁都快。',
  },
  守望相助: {
    summary: '农忙水旱彼此搭手，一家有难全村出头。',
    behaviorGuide: '对外来流匪或横征暴敛极其团结，待肯出力的厚道人格外热络。',
  },
  爱惜手艺: {
    summary: '把祖传手艺看作安身立命之本，容不得敷衍。',
    behaviorGuide: '嫌弃偷工减料的次货，见人真正懂行便眉开眼笑，肯多指点两句。',
  },
  吃软不吃硬: {
    summary: '好言相求多半肯帮，拿势压人立刻撂挑子。',
    behaviorGuide: '越是客气请教越痛快，一旦被人居高临下指使便宁可不做这桩生意。',
  },
  敬畏神明: {
    summary: '信奉举头三尺有神明，忌讳妄语亵渎。',
    behaviorGuide: '凡事讲究吉凶时日，见人毁碑拆庙或口出狂言便深恶痛绝。',
  },
  识草辨毒: {
    summary: '常年与山草蛇虫打交道，一眼能分药性与毒性。',
    behaviorGuide: '随身带着干草药包，看人先看气色伤情，对伤病之人常留几分慈悲。',
  },
  // Personal trait cards paired with encounter group templates
  江湖耳目: {
    summary: '熟稔三教九流暗语与近道消息。',
    behaviorGuide: '说话夹带行话，总能从路人神色与货箱封泥里看出端倪，但绝不白白泄露消息。',
  },
  山野直觉: {
    summary: '对天象、兽踪与埋伏有近乎本能的警觉。',
    behaviorGuide: '话少且直来直去，厌恶城里人的弯弯绕，判断人品只看举手投足是否踏实。',
  },
  宗法执念: {
    summary: '把祖宗规矩与族中体面看得比性命更重。',
    behaviorGuide: '动辄引经据典或搬出先人旧例，谈条件时给足台阶比讲道理管用得多。',
  },
  乱世求生欲: {
    summary: '经历过饥寒流离，对危机嗅觉极敏锐。',
    behaviorGuide: '极度珍惜随身口粮与退路，遇到明显不对劲的局势宁可先跑也不硬撑。',
  },
  算盘精明: {
    summary: '一切交情与恩怨都能折算成筹码。',
    behaviorGuide: '说话客气周全却步步紧逼底价，最看重信用背书与可见的实在利益。',
  },
  文人傲骨: {
    summary: '宁守清贫气节，不愿折腰趋炎附势。',
    behaviorGuide: '重名节胜于钱财，以理服人、以礼相待则倾囊相助，利诱反遭白眼。',
  },
  市井通晓: {
    summary: '深谙瓦肆暗巷的门道与偏门营生。',
    behaviorGuide: '表面装作寻常匠人小贩，实则摸清暗渠密道，办事讲究两不相欠。',
  },
  走南闯北: {
    summary: '见过各州县风土人情，遇事老练不怯场。',
    behaviorGuide: '谈吐自带风霜气，善于在陌生地方迅速找准门路与落脚处。',
  },
  茶肆百晓: {
    summary: '全镇旧闻秘辛装了一肚子，话匣子一开停不住。',
    behaviorGuide: '请两碗热茶便能把各家恩怨数个大概，只是真伪需听者自辨。',
  },
  泥土本色: {
    summary: '性子朴实肯干，最看重一分耕耘一分收成。',
    behaviorGuide: '不信空口画饼，只认实在本事与热心肠，认准了人便死心塌地相帮。',
  },
  匠心执着: {
    summary: '认准一事便精雕细琢，绝不肯凑合了事。',
    behaviorGuide: '做事慢却极稳妥，极度反感外行催促指手画脚。',
  },
  信鬼敬神: {
    summary: '深信因果报应与乡间忌讳，行事格外谨慎。',
    behaviorGuide: '立誓发愿极当真，常把天灾人祸归于失德犯忌，善待行善积德之人。',
  },
  百草通灵: {
    summary: '通晓山林药性与外伤调理，临危不乱。',
    behaviorGuide: '话语平和细心，遇人受伤总先看创口与脉象，极反感糟蹋药材山林。',
  },
  山泽野性: {
    summary: '久居荒岭不受拘束，骨子里透着悍勇与警觉。',
    behaviorGuide: '说话粗直不讲客套，吃硬架势但服真本事，宁死不愿受官府捆缚。',
  },
};

export function buildDefaultTraitCardContent(
  traitName: string,
  characterName?: string,
): { summary: string; behaviorGuide: string } {
  const preset = TRAIT_GUIDE_TEMPLATES[traitName.trim()];
  if (preset) return preset;
  return {
    summary: characterName
      ? `${characterName}身上显露的独特品性「${traitName}」。`
      : `世间少见的个人特质「${traitName}」。`,
    behaviorGuide: `言行举止常受「${traitName}」牵引，在面临利益取舍与危急关头尤为明显。`,
  };
}

type GroupArchetype = 'authority' | 'gang' | 'academy' | 'clan' | 'guild' | 'bandit' | 'commune';

/**
 * Coarse kind of group guessed from its name. Drives the default ethos traits and, when the pack lists no
 * member occupations, which social classes its people come from.
 */
function groupArchetypeForName(name: string): GroupArchetype | null {
  if (/[衙官卫军营兵捕]/.test(name)) return 'authority';
  if (/义庄|乡勇|遗民|流民/.test(name)) return 'commune';
  if (/[书院儒文学]|[诗书儒学雅吟]社/.test(name)) return 'academy';
  if (/宗族|乡绅|族老|老会/.test(name)) return 'clan';
  if (/帮会|商帮|[帮漕盐船舵]/.test(name)) return 'gang';
  if (/[商行号马铺]/.test(name)) return 'guild';
  if (/[寨寇匪盗]/.test(name)) return 'bandit';
  if (/[民遗]/.test(name)) return 'commune';
  return null;
}

const GROUP_ARCHETYPE_TRAITS: Record<GroupArchetype, string[]> = {
  authority: ['严苛盘查', '看重权势', '戒备多疑'],
  gang: ['抱团护短', '重江湖规矩', '精明逐利'],
  academy: ['讲体面', '爱惜羽毛', '清高自持'],
  clan: ['重门第', '宗亲互保', '排外守旧'],
  guild: ['精明逐利', '讲究契约', '圆滑世故'],
  bandit: ['桀骜狠辣', '多疑防备', '唯利是图'],
  commune: ['抱团自保', '重乡谊', '刚直倔强'],
};

const DEFAULT_GROUP_TRAITS = ['务实抱团', '守旧规', '外松内紧'];

const GROUP_ARCHETYPE_CLASSES: Record<GroupArchetype, SocialClass[]> = {
  authority: ['gentry', 'scholar'],
  gang: ['destitute', 'merchant'],
  academy: ['scholar', 'gentry'],
  clan: ['peasant', 'gentry'],
  guild: ['merchant', 'artisan'],
  bandit: ['destitute', 'peasant'],
  commune: ['peasant', 'artisan', 'destitute'],
};

export function suggestTraitsForGroupName(factionName: string): string[] {
  const archetype = groupArchetypeForName(factionName);
  return archetype ? [...GROUP_ARCHETYPE_TRAITS[archetype]] : [...DEFAULT_GROUP_TRAITS];
}

/** Social classes that tend to make up a group with this name; null when the name says nothing useful */
export function groupMemberClassesForName(groupName: string): SocialClass[] | null {
  const archetype = groupArchetypeForName(groupName);
  return archetype ? [...GROUP_ARCHETYPE_CLASSES[archetype]] : null;
}

export function buildDefaultFactionGroupCard(
  id: string,
  factionName: string,
  year: number,
  customs: string,
  _legacyCommonTraits: string[] = [],
  locationId?: string,
  locationName?: string,
): GroupCard {
  // Each group gets its own distinct trait profile instead of sharing one flat global trait list
  const baseTraits = suggestTraitsForGroupName(factionName);

  return {
    id,
    name: factionName,
    locationId,
    locationName,
    sharedTraits: baseTraits,
    description: `活跃于此地的「${factionName}」，行事受当地风气（${customs.slice(0, 48)}）影响颇深，内部自有规矩与消息渠道。`,
    attitudeNote: '初来乍到者须先摸清其忌讳，方可打交道。',
    discoveredYear: year,
    source: 'world_setup',
  };
}

export interface EncounterGroupTemplate {
  locationKinds: Array<'city' | 'town' | 'village' | 'wilderness'>;
  name: string;
  sharedTraits: string[];
  description: string;
  attitudeNote: string;
  personalTraitName: string;
  personalTraitSummary: string;
  personalTraitGuide: string;
}

export const ENCOUNTER_GROUP_TEMPLATES: readonly EncounterGroupTemplate[] = [
  {
    locationKinds: ['town', 'city'],
    name: '渡口脚夫帮',
    sharedTraits: ['抱团护短', '消息灵通', '认钱不认人'],
    description: '盘踞在码头与城门的苦力行会，平日替商旅搬货引路，暗地掌握着城内外最快的风声。',
    attitudeNote: '出手阔绰或同乡引荐则极好说话，若敢克扣脚钱便会处处使绊子。',
    personalTraitName: '江湖耳目',
    personalTraitSummary: '熟稔三教九流暗语与近道消息。',
    personalTraitGuide: '说话夹带行话，总能从路人神色与货箱封泥里看出端倪，但绝不白白泄露消息。',
  },
  {
    locationKinds: ['wilderness'],
    name: '深山老猎户',
    sharedTraits: ['沉默寡言', '忌讳山规', '重承诺'],
    description: '世代靠山吃山的散居猎户与采药人，熟悉林间瘴气兽道，极反感官差与外来盗匪惊扰山林。',
    attitudeNote: '守山规、懂礼数者可得指引借宿；若滥杀生灵或带兵进山则立刻翻脸。',
    personalTraitName: '山野直觉',
    personalTraitSummary: '对天象、兽踪与埋伏有近乎本能的警觉。',
    personalTraitGuide: '话少且直来直去，厌恶城里人的弯弯绕，判断人品只看举手投足是否踏实。',
  },
  {
    locationKinds: ['village', 'town'],
    name: '乡里宗族老会',
    sharedTraits: ['排外守旧', '极重脸面', '宗亲互保'],
    description: '由数姓族老把持的乡间议事圈子，田水婚丧皆需族中点头，对不守乡约的外来客极为警惕。',
    attitudeNote: '凡事讲辈分与体面，宁可暗中吃亏也不愿闹上公堂失了宗族颜面。',
    personalTraitName: '宗法执念',
    personalTraitSummary: '把祖宗规矩与族中体面看得比性命更重。',
    personalTraitGuide: '动辄引经据典或搬出先人旧例，谈条件时给足台阶比讲道理管用得多。',
  },
  {
    locationKinds: ['wilderness', 'town'],
    name: '北道流民结社',
    sharedTraits: ['抱团求生', '戒备官府', '易激易散'],
    description: '因灾荒或兵役背井离乡的流民自发聚成的小伙计，彼此照应换粮宿营，对官差和豪强充满敌意。',
    attitudeNote: '一碗热粥就能换来真心报信，但若露出轻蔑或官威则立刻四散防备。',
    personalTraitName: '乱世求生欲',
    personalTraitSummary: '经历过饥寒流离，对危机嗅觉极敏锐。',
    personalTraitGuide: '极度珍惜随身口粮与退路，遇到明显不对劲的局势宁可先跑也不硬撑。',
  },
  {
    locationKinds: ['city'],
    name: '南市牙行商帮',
    sharedTraits: ['精明逐利', '讲究契约', '人脉盘根'],
    description: '掌控城中粮盐布匹买卖的中人与掌柜群体，表面笑脸迎人，实则彼此互通声气、垄断行价。',
    attitudeNote: '信守契约者可借力周转，若敢赖账或坏了行规，全城商号都会关门谢客。',
    personalTraitName: '算盘精明',
    personalTraitSummary: '一切交情与恩怨都能折算成筹码。',
    personalTraitGuide: '说话客气周全却步步紧逼底价，最看重信用背书与可见的实在利益。',
  },
  {
    locationKinds: ['city'],
    name: '墨香书院清流',
    sharedTraits: ['清高自持', '爱惜羽毛', '好论时政'],
    description: '由州学弟子、落第书生与致仕幕僚结成的清议圈子，常在文会评点官声民瘼，颇能左右城中舆论。',
    attitudeNote: '以礼相敬、以道义相请则愿执笔发声；若拿铜臭强压只会招来冷眼讽刺。',
    personalTraitName: '文人傲骨',
    personalTraitSummary: '宁守清贫气节，不愿折腰趋炎附势。',
    personalTraitGuide: '重名节胜于钱财，以理服人、以礼相待则倾囊相助，利诱反遭白眼。',
  },
  {
    locationKinds: ['city'],
    name: '暗巷百工坊',
    sharedTraits: ['外松内紧', '护短守密', '手艺杂精'],
    description: '隐身城隅瓦肆与旧货市中的修锁匠、戏班子与古玩掮客，明面各做小本营生，暗里消息与偏门门路极广。',
    attitudeNote: '不问来历只论规矩，守口如瓶者可托办难事，若泄密报官则永被拉黑。',
    personalTraitName: '市井通晓',
    personalTraitSummary: '深谙瓦肆暗巷的门道与偏门营生。',
    personalTraitGuide: '表面装作寻常匠人小贩，实则摸清暗渠密道，办事讲究两不相欠。',
  },
  {
    locationKinds: ['town'],
    name: '骡马行脚商队',
    sharedTraits: ['讲究契约', '抱团护短', '熟知路况'],
    description: '常年穿梭州县集镇的骡马把式与押车镖伙，熟悉各条官道山路的关卡匪情，最讲路上照应。',
    attitudeNote: '懂行规、肯搭把手者可顺道搭伴同行，若顺手牵羊则会被全道镖行记名。',
    personalTraitName: '走南闯北',
    personalTraitSummary: '见过各州县风土人情，遇事老练不怯场。',
    personalTraitGuide: '谈吐自带风霜气，善于在陌生地方迅速找准门路与落脚处。',
  },
  {
    locationKinds: ['town', 'city'],
    name: '茶坊评书闲客',
    sharedTraits: ['爱议是非', '消息灵通', '看热闹不嫌事大'],
    description: '终日围坐茶棚听书下棋的退伍老卒、账房闲人与走卒，城厢乡野的大小秘闻不出三日必传到此桌。',
    attitudeNote: '几文茶钱便能打开话匣子，只是言辞常添油加醋，须自己分辨真假。',
    personalTraitName: '茶肆百晓',
    personalTraitSummary: '全镇旧闻秘辛装了一肚子，话匣子一开停不住。',
    personalTraitGuide: '请两碗热茶便能把各家恩怨数个大概，只是真伪需听者自辨。',
  },
  {
    locationKinds: ['village'],
    name: '青苗互助社',
    sharedTraits: ['务实抱团', '重乡谊', '守望相助'],
    description: '庄户人家自发结成的换工合牛互助会，春耕同修水渠、秋收共防盗粮，是村里最实在的根基。',
    attitudeNote: '肯出力帮工或真心为乡里解难者很快能融入，游手好闲者则不受待见。',
    personalTraitName: '泥土本色',
    personalTraitSummary: '性子朴实肯干，最看重一分耕耘一分收成。',
    personalTraitGuide: '不信空口画饼，只认实在本事与热心肠，认准了人便死心塌地相帮。',
  },
  {
    locationKinds: ['village', 'town'],
    name: '老工匠作坊帮',
    sharedTraits: ['守旧规', '爱惜手艺', '吃软不吃硬'],
    description: '由铁匠、木作、陶窑与篾匠世代相传的小行帮，师徒名分极严，打造修补器物皆有独门门道。',
    attitudeNote: '虚心请教、尊重手艺者常能讨到好器物，若轻慢催促则宁可不接这单活。',
    personalTraitName: '匠心执着',
    personalTraitSummary: '认准一事便精雕细琢，绝不肯凑合了事。',
    personalTraitGuide: '做事慢却极稳妥，极度反感外行催促指手画脚。',
  },
  {
    locationKinds: ['village'],
    name: '社庙香火会',
    sharedTraits: ['敬畏神明', '排外守旧', '极重脸面'],
    description: '执掌乡间土地庙、义仓与祈雨社戏的乡老执事，平日调停邻里纠纷，灾年则凭名册放粮济急。',
    attitudeNote: '敬重乡俗与先人墓冢者可得照拂，若坏了社庙规矩便会遭全村冷遇。',
    personalTraitName: '信鬼敬神',
    personalTraitSummary: '深信因果报应与乡间忌讳，行事格外谨慎。',
    personalTraitGuide: '立誓发愿极当真，常把天灾人祸归于失德犯忌，善待行善积德之人。',
  },
  {
    locationKinds: ['wilderness'],
    name: '荒岭采药客',
    sharedTraits: ['识草辨毒', '重承诺', '戒备多疑'],
    description: '三五成群钻进深山采挖黄精与草药的药农行帮，熟知断崖溪涧与毒虫出没处，常备救急草药。',
    attitudeNote: '以物易药或帮手驱兽则极重情分，若觊觎其药圃秘径便立刻翻脸隐迹。',
    personalTraitName: '百草通灵',
    personalTraitSummary: '通晓山林药性与外伤调理，临危不乱。',
    personalTraitGuide: '话语平和细心，遇人受伤总先看创口与脉象，极反感糟蹋药材山林。',
  },
  {
    locationKinds: ['wilderness'],
    name: '古道炭窑帮',
    sharedTraits: ['抱团自保', '戒备官府', '桀骜狠辣'],
    description: '盘踞荒山僻坳烧炭伐木的逃户与悍勇汉子，离官署极远，自定山场界碑，对外来强人毫不手软。',
    attitudeNote: '以酒肉平等相交尚能借火歇脚，若露出官差派头或想强占地界则当场动刀。',
    personalTraitName: '山泽野性',
    personalTraitSummary: '久居荒岭不受拘束，骨子里透着悍勇与警觉。',
    personalTraitGuide: '说话粗直不讲客套，吃硬架势但服真本事，宁死不愿受官府捆缚。',
  },
];

export type CardUpsertOutcome = 'created' | 'updated' | 'kept';

/**
 * True when the write itself comes from the player. Players may rewrite any card; every other writer
 * (AI, encounter templates) has to respect what the player wrote.
 */
function isPlayerWrite(input: { source?: string; userEdited?: boolean }): boolean {
  return input.userEdited === true || (input.source ?? 'player') === 'player';
}

function assertLength(label: string, value: string, max: number) {
  if (value.length > max) {
    throw new Error(`${label}最多 ${max} 字，当前 ${value.length} 字。`);
  }
}

function withCharacterTraits(save: WorldSave, characterId: string, traits: string[]): WorldSave {
  const char = save.characters[characterId];
  if (!char) return save;
  return { ...save, characters: { ...save.characters, [characterId]: { ...char, traits } } };
}

/** Puts a trait name on a character that does not carry it yet */
function addTraitToCharacter(save: WorldSave, characterId: string, traitName: string): WorldSave {
  const char = save.characters[characterId];
  if (!char || char.traits.includes(traitName)) return save;
  if (char.traits.length >= MAX_CHARACTER_TRAITS) {
    throw new Error(`「${char.name}」的特质已满 ${MAX_CHARACTER_TRAITS} 项，请先删去一项再挂上新特质。`);
  }
  return withCharacterTraits(save, characterId, [...char.traits, traitName]);
}

/** Renames a trait on a character; a character that already carries the new name just drops the old one */
function renameTraitOnCharacter(
  save: WorldSave,
  characterId: string,
  from: string,
  to: string,
): WorldSave {
  const char = save.characters[characterId];
  if (!char) return save;
  if (!char.traits.includes(from)) return addTraitToCharacter(save, characterId, to);
  const traits = char.traits.includes(to)
    ? char.traits.filter((t) => t !== from)
    : char.traits.map((t) => (t === from ? to : t));
  return withCharacterTraits(save, characterId, traits);
}

export interface GroupCardUpsertInput {
  id?: string;
  name: string;
  /** `null` clears the location when editing; omitted keeps the current one */
  locationId?: string | null;
  locationName?: string | null;
  sharedTraits: string[];
  description: string;
  /** `null` clears the note when editing; omitted keeps the current one */
  attitudeNote?: string | null;
  source?: GroupCard['source'];
  userEdited?: boolean;
}

export function upsertGroupCard(
  save: WorldSave,
  input: GroupCardUpsertInput,
): { save: WorldSave; card: GroupCard; outcome: CardUpsertOutcome } {
  const existingCards = save.groupCards ?? [];
  const trimmedName = input.name.trim();
  if (!trimmedName) {
    throw new Error('群体名称不能为空。');
  }
  assertLength('群体名称', trimmedName, CODEX_LIMITS.groupName);

  const cleanedTraits = Array.from(
    new Set(input.sharedTraits.map((t) => t.trim()).filter(Boolean)),
  );
  const oversizedTrait = cleanedTraits.find((t) => t.length > CODEX_LIMITS.groupTraitLength);
  if (oversizedTrait) {
    throw new Error(`群体特征「${oversizedTrait}」超过 ${CODEX_LIMITS.groupTraitLength} 字，请精简。`);
  }
  const traits = cleanedTraits.slice(0, CODEX_LIMITS.groupTraitCount);

  const description = input.description.trim();
  assertLength('群体描述', description, CODEX_LIMITS.groupDescription);
  const attitudeNote = input.attitudeNote?.trim() || undefined;
  if (attitudeNote) {
    assertLength('对外态度', attitudeNote, CODEX_LIMITS.groupAttitudeNote);
  }

  const loc = input.locationId
    ? save.map.locations.find((l) => l.id === input.locationId)
    : undefined;

  const existingIdx = input.id
    ? existingCards.findIndex((g) => g.id === input.id)
    : existingCards.findIndex((g) => g.name === trimmedName);
  const prev = existingIdx !== -1 ? existingCards[existingIdx] : undefined;

  if (prev) {
    // A card the player wrote is authoritative: other writers may join it, never rewrite it. And a "new"
    // group that turns out to share a name with an existing card is that group, not a second one.
    if (!isPlayerWrite(input) && (!input.id || prev.userEdited)) {
      return { save, card: prev, outcome: 'kept' };
    }
    // Creating over an existing name would silently replace a card the player may not have meant to touch
    if (!input.id) {
      throw new Error(`已有同名群体「${trimmedName}」，要改动它请点那张卡片上的「修改」。`);
    }
    if (existingCards.some((g) => g.id !== prev.id && g.name === trimmedName)) {
      throw new Error(`已有另一张群体卡叫「${trimmedName}」，请换一个名称。`);
    }

    const locationId = input.locationId === null ? undefined : (input.locationId ?? prev.locationId);
    const locationName =
      input.locationId === null || input.locationName === null
        ? undefined
        : (loc?.name ?? input.locationName ?? prev.locationName);
    const card: GroupCard = {
      ...prev,
      name: trimmedName,
      locationId,
      locationName,
      sharedTraits: traits.length > 0 ? traits : prev.sharedTraits,
      description: description || prev.description,
      attitudeNote: input.attitudeNote === null ? undefined : (attitudeNote ?? prev.attitudeNote),
      source: input.source ?? prev.source,
      userEdited: input.userEdited ?? prev.userEdited,
    };
    const nextCards = [...existingCards];
    nextCards[existingIdx] = card;
    let nextSave: WorldSave = { ...save, groupCards: nextCards };

    // The factions list is what the AI is told the world's powers are, so it has to follow a rename
    if (prev.name !== trimmedName) {
      const factions = save.factions.map((f) => (f === prev.name ? trimmedName : f));
      if (!factions.includes(trimmedName)) factions.push(trimmedName);
      nextSave = { ...nextSave, factions };
    }

    nextSave = appendEventLog(nextSave, {
      type: 'group_card_updated',
      locationId: card.locationId,
      summary: `更新群体特征卡【${card.name}】（特征：${card.sharedTraits.join('、')}）`,
    });
    return { save: nextSave, card, outcome: 'updated' };
  }

  const alloc = allocateId(save, 'grp');
  let nextSave = alloc.save;
  const card: GroupCard = {
    id: alloc.id,
    name: trimmedName,
    locationId: input.locationId ?? undefined,
    locationName: input.locationName ?? loc?.name,
    sharedTraits: traits.length > 0 ? traits : ['自成一派'],
    description: description || `活跃于此地的群体「${trimmedName}」。`,
    attitudeNote,
    clout: 'steady',
    discoveredYear: nextSave.year,
    source: input.source ?? 'player',
    userEdited: input.userEdited ?? ((input.source ?? 'player') === 'player'),
  };
  const nextFactions = nextSave.factions.includes(trimmedName)
    ? nextSave.factions
    : [...nextSave.factions, trimmedName];
  nextSave = {
    ...nextSave,
    factions: nextFactions,
    groupCards: [...existingCards, card],
  };
  nextSave = appendEventLog(nextSave, {
    type: 'group_card_discovered',
    locationId: card.locationId,
    summary: `收录群体特征卡【${card.name}】（特征：${card.sharedTraits.join('、')}）`,
  });

  return { save: nextSave, card, outcome: 'created' };
}

export function shiftGroupClout(
  save: WorldSave,
  groupId: string,
  delta: 1 | -1,
  reason: string,
): WorldSave {
  const cards = save.groupCards ?? [];
  const idx = cards.findIndex((g) => g.id === groupId);
  if (idx === -1) return save;
  const order: GroupClout[] = ['declining', 'steady', 'rising'];
  const cur: GroupClout = cards[idx].clout ?? 'steady';
  const curIdx = order.indexOf(cur);
  const nextIdx = Math.max(0, Math.min(order.length - 1, curIdx + delta));
  const nextClout = order[nextIdx];
  if (nextClout === cur) return save;

  const updatedCard: GroupCard = { ...cards[idx], clout: nextClout };
  const nextCards = [...cards];
  nextCards[idx] = updatedCard;

  const locId = updatedCard.locationId ?? save.map.locations[0]?.id ?? 'loc_city_1';
  const fAlloc = allocateId(save, 'fact');
  let nextSave = fAlloc.save;
  const summary = `「${updatedCard.name}」因${reason}，声势转为【${GROUP_CLOUT_META[nextClout].label}】。`;
  nextSave = {
    ...nextSave,
    groupCards: nextCards,
    facts: [
      ...nextSave.facts,
      {
        id: fAlloc.id,
        year: nextSave.year,
        season: nextSave.season,
        locationId: locId,
        involvedNpcIds: [],
        tags: ['group_clout', nextClout],
        summary,
        weight: 2,
      },
    ],
  };
  return appendEventLog(nextSave, {
    type: 'group_clout_changed',
    locationId: updatedCard.locationId,
    summary,
    payload: { groupId, from: cur, to: nextClout, reason },
  });
}

export function deleteGroupCard(save: WorldSave, cardId: string): WorldSave {
  const existing = (save.groupCards ?? []).find((g) => g.id === cardId);
  if (!existing) return save;

  let nextSave: WorldSave = {
    ...save,
    groupCards: (save.groupCards ?? []).filter((g) => g.id !== cardId),
    // The name was added to the factions list when the card was created, so it leaves with it
    factions: save.factions.filter((f) => f !== existing.name),
  };

  // Members lose the membership along with the card
  const members = Object.values(save.characters).filter((c) => c.groupIds?.includes(cardId));
  if (members.length > 0) {
    const characters = { ...save.characters };
    for (const member of members) {
      const rest = (member.groupIds ?? []).filter((gid) => gid !== cardId);
      characters[member.id] = { ...member, groupIds: rest.length > 0 ? rest : undefined };
    }
    nextSave = { ...nextSave, characters };
  }

  return appendEventLog(nextSave, {
    type: 'group_card_deleted',
    summary: `移除群体特征卡【${existing.name}】`,
  });
}

export interface TraitCardUpsertInput {
  id?: string;
  name: string;
  /** `null` turns the card into a world-wide definition; omitted keeps the current owner when editing */
  characterId?: string | null;
  characterName?: string;
  summary: string;
  behaviorGuide: string;
  source?: PersonalTraitCard['source'];
  userEdited?: boolean;
}

export function upsertTraitCard(
  save: WorldSave,
  input: TraitCardUpsertInput,
): { save: WorldSave; card: PersonalTraitCard; outcome: CardUpsertOutcome } {
  const existingCards = save.traitCards ?? [];
  const trimmedName = input.name.trim();
  if (!trimmedName) {
    throw new Error('个人特质名称不能为空。');
  }
  assertLength('特质名称', trimmedName, CODEX_LIMITS.traitName);
  const summary = input.summary.trim();
  const behaviorGuide = input.behaviorGuide.trim();
  assertLength(`「${trimmedName}」的一句概括`, summary, CODEX_LIMITS.traitSummary);
  assertLength(`「${trimmedName}」的言行指南`, behaviorGuide, CODEX_LIMITS.traitGuide);

  const existingIdx = input.id
    ? existingCards.findIndex((t) => t.id === input.id)
    : existingCards.findIndex(
        (t) => t.name === trimmedName && (t.characterId ?? '') === (input.characterId ?? ''),
      );
  const prev = existingIdx !== -1 ? existingCards[existingIdx] : undefined;

  if (prev) {
    // A card the player wrote or edited is authoritative: AI may not rewrite it
    if (!isPlayerWrite(input) && prev.userEdited) {
      return { save, card: prev, outcome: 'kept' };
    }
    // Creating over an existing name would silently replace a card the player may not have meant to touch.
    // System writers merge instead: they refine a default card with the same name for the same character.
    if (!input.id && isPlayerWrite(input)) {
      throw new Error(`已有同名特质卡「${trimmedName}」，要改动它请点那张卡片上的「修改」。`);
    }
  }

  // Who the card belongs to afterwards: clearing the owner makes it a world-wide definition
  const ownerId = prev
    ? input.characterId === null
      ? undefined
      : (input.characterId ?? prev.characterId)
    : (input.characterId ?? undefined);
  const owner = ownerId ? save.characters[ownerId] : undefined;
  const ownerName = ownerId ? (input.characterName ?? owner?.name ?? prev?.characterName) : undefined;

  if (prev) {
    const duplicateExists = existingCards.some(
      (t) =>
        t.id !== prev.id &&
        t.name === trimmedName &&
        (t.characterId ?? '') === (ownerId ?? ''),
    );
    if (duplicateExists) {
      throw new Error(`已有同名特质卡「${trimmedName}」，请勿重复命名。`);
    }
    const card: PersonalTraitCard = {
      ...prev,
      name: trimmedName,
      characterId: ownerId,
      characterName: ownerName,
      summary: summary || prev.summary,
      behaviorGuide: behaviorGuide || prev.behaviorGuide,
      source: input.source ?? prev.source,
      userEdited: input.userEdited ?? prev.userEdited,
    };
    const nextCards = [...existingCards];
    nextCards[existingIdx] = card;
    let nextSave: WorldSave = { ...save, traitCards: nextCards };

    // The card is what puts the trait on its owner, so both sides have to agree after an edit
    const prevOwnerId = prev.characterId;
    const renamed = prev.name !== trimmedName;
    if (prevOwnerId && prevOwnerId === ownerId) {
      if (renamed && save.characters[prevOwnerId]) {
        nextSave = renameTraitOnCharacter(nextSave, prevOwnerId, prev.name, trimmedName);
      }
    } else if (prevOwnerId && !ownerId) {
      // Turning an owned card into a shared definition keeps the trait on its previous owner,
      // updating the name if the card was renamed at the same time.
      if (renamed && save.characters[prevOwnerId]?.traits.includes(prev.name)) {
        nextSave = renameTraitOnCharacter(nextSave, prevOwnerId, prev.name, trimmedName);
      }
    } else {
      // Moving to a different owner takes the trait away from the previous one.
      if (prevOwnerId && ownerId && save.characters[prevOwnerId]?.traits.includes(prev.name)) {
        nextSave = withCharacterTraits(
          nextSave,
          prevOwnerId,
          save.characters[prevOwnerId].traits.filter((t) => t !== prev.name),
        );
      }
      if (owner) {
        nextSave = addTraitToCharacter(nextSave, owner.id, trimmedName);
      }
    }

    // A renamed world-wide definition keeps naming the trait for everyone who relies on it
    if (renamed && !prevOwnerId && !ownerId) {
      for (const char of Object.values(save.characters)) {
        if (!char.traits.includes(prev.name)) continue;
        const hasOwnCard = existingCards.some(
          (t) => t.id !== prev.id && t.name === prev.name && t.characterId === char.id,
        );
        if (hasOwnCard) continue;
        nextSave = renameTraitOnCharacter(nextSave, char.id, prev.name, trimmedName);
      }
    }

    nextSave = appendEventLog(nextSave, {
      type: 'trait_card_updated',
      actorId: card.characterId,
      summary: `更新个人特质卡【${card.name}】${card.characterName ? `（${card.characterName}）` : ''}`,
    });
    return { save: nextSave, card, outcome: 'updated' };
  }

  const alloc = allocateId(save, 'trt');
  let nextSave = alloc.save;
  const defaults = buildDefaultTraitCardContent(trimmedName, ownerName);
  const card: PersonalTraitCard = {
    id: alloc.id,
    name: trimmedName,
    characterId: ownerId,
    characterName: ownerName,
    summary: summary || defaults.summary,
    behaviorGuide: behaviorGuide || defaults.behaviorGuide,
    discoveredYear: nextSave.year,
    source: input.source ?? 'player',
    userEdited: input.userEdited ?? ((input.source ?? 'player') === 'player'),
  };
  nextSave = {
    ...nextSave,
    traitCards: [...existingCards, card],
  };

  // Sync onto character.traits if bound to a specific character
  if (owner) {
    nextSave = addTraitToCharacter(nextSave, owner.id, trimmedName);
  }

  nextSave = appendEventLog(nextSave, {
    type: 'trait_card_discovered',
    actorId: card.characterId,
    summary: `收录个人特质卡【${card.name}】${card.characterName ? `（${card.characterName}）` : ''}`,
  });

  return { save: nextSave, card, outcome: 'created' };
}

export function deleteTraitCard(save: WorldSave, cardId: string): WorldSave {
  const existing = (save.traitCards ?? []).find((t) => t.id === cardId);
  if (!existing) return save;

  let nextSave: WorldSave = {
    ...save,
    traitCards: (save.traitCards ?? []).filter((t) => t.id !== cardId),
  };

  // The card is what puts the trait on its owner, so the trait leaves with it and is not re-collected later
  const owner = existing.characterId ? save.characters[existing.characterId] : undefined;
  if (owner && owner.traits.includes(existing.name)) {
    nextSave = withCharacterTraits(
      nextSave,
      owner.id,
      owner.traits.filter((t) => t !== existing.name),
    );
  }

  return appendEventLog(nextSave, {
    type: 'trait_card_deleted',
    actorId: existing.characterId,
    summary: `移除个人特质卡【${existing.name}】`,
  });
}

export function updateStoryDirectives(
  save: WorldSave,
  patch: Partial<StoryDirectives>,
): WorldSave {
  const prev: StoryDirectives = save.storyDirectives ?? {
    longBackground: '',
    collectiveEthos: '',
    commonTraits: [],
  };
  const clampField = (val: string | undefined, max: number): string | undefined => {
    const trimmed = val?.trim().slice(0, max) ?? '';
    return trimmed || undefined;
  };
  const nextLongBg =
    patch.longBackground !== undefined
      ? patch.longBackground.trim().slice(0, CODEX_LIMITS.longBackground)
      : prev.longBackground.slice(0, CODEX_LIMITS.longBackground);
  const nextEthos =
    patch.collectiveEthos !== undefined
      ? patch.collectiveEthos.trim().slice(0, CODEX_LIMITS.collectiveEthos)
      : prev.collectiveEthos.slice(0, CODEX_LIMITS.collectiveEthos);
  const nextTone =
    'toneOverride' in patch
      ? clampField(patch.toneOverride, CODEX_LIMITS.toneOverride)
      : clampField(prev.toneOverride, CODEX_LIMITS.toneOverride);
  const nextConflict =
    'centralConflict' in patch
      ? clampField(patch.centralConflict, CODEX_LIMITS.centralConflict)
      : clampField(prev.centralConflict, CODEX_LIMITS.centralConflict);
  const nextTaboos =
    'narrativeTaboos' in patch
      ? clampField(patch.narrativeTaboos, CODEX_LIMITS.narrativeTaboos)
      : clampField(prev.narrativeTaboos, CODEX_LIMITS.narrativeTaboos);
  const nextScale =
    'narrativeScale' in patch ? patch.narrativeScale : prev.narrativeScale;

  const nextDirectives: StoryDirectives = {
    ...prev,
    longBackground: nextLongBg,
    collectiveEthos: nextEthos,
    commonTraits: patch.commonTraits
      ? Array.from(new Set(patch.commonTraits.map((t) => t.trim()).filter(Boolean))).slice(0, 8)
      : prev.commonTraits,
    toneOverride: nextTone,
    centralConflict: nextConflict,
    narrativeScale: nextScale,
    narrativeTaboos: nextTaboos,
  };
  const nextSave: WorldSave = {
    ...save,
    storyDirectives: nextDirectives,
  };
  return appendEventLog(nextSave, {
    type: 'story_directives_updated',
    summary: '更新世界背景与故事走向设定',
  });
}

export function ensureCharacterTraitCards(
  save: WorldSave,
  characterId: string,
  source: PersonalTraitCard['source'] = 'encounter',
): WorldSave {
  const char = save.characters[characterId];
  if (!char) return save;

  let nextSave = save;
  for (const traitName of char.traits) {
    const exists = (nextSave.traitCards ?? []).some(
      (t) => t.name === traitName && (t.characterId === char.id || !t.characterId),
    );
    if (!exists) {
      const defaults = buildDefaultTraitCardContent(traitName, char.name);
      nextSave = upsertTraitCard(nextSave, {
        name: traitName,
        characterId: char.id,
        characterName: char.name,
        summary: defaults.summary,
        behaviorGuide: defaults.behaviorGuide,
        source,
      }).save;
    }
  }
  return nextSave;
}

/** Groups discovered in play (as opposed to the opening setup) already recorded at a location */
export function countDiscoveredGroupsAt(save: WorldSave, locationId: string): number {
  return (save.groupCards ?? []).filter(
    (g) => g.locationId === locationId && (g.source === 'encounter' || g.source === 'ai'),
  ).length;
}

/**
 * Picks the local NPC a freshly discovered group pulls in. Never the player, a key NPC (the player placed
 * them), or someone who already belongs to a group; only someone who still has room for the group's trait.
 */
export function pickNewGroupMember(
  save: WorldSave,
  locationId: string,
): Character | undefined {
  return Object.values(save.characters).find(
    (c) =>
      c.status === 'alive' &&
      !c.isPlayerControlled &&
      !c.isKeyNpc &&
      c.locationId === locationId &&
      (c.groupIds ?? []).length === 0 &&
      c.traits.length < MAX_CHARACTER_TRAITS,
  );
}

/**
 * Deterministically discovers a new regional/wilderness group card + local personal trait card
 * when arriving at a location that does not yet have an encounter group card.
 */
export function discoverEncounterGroupCard(
  save: WorldSave,
  locationId: string,
): { save: WorldSave; groupCard: GroupCard | null; traitCard: PersonalTraitCard | null } {
  const loc = save.map.locations.find((l) => l.id === locationId);
  if (!loc) return { save, groupCard: null, traitCard: null };

  const existingGroups = save.groupCards ?? [];
  const alreadyHasEncounterHere = countDiscoveredGroupsAt(save, locationId) > 0;
  if (alreadyHasEncounterHere) {
    return { save, groupCard: null, traitCard: null };
  }

  const existingNames = new Set(existingGroups.map((g) => g.name));
  const eligibleByLocation = ENCOUNTER_GROUP_TEMPLATES.filter(
    (tpl) =>
      tpl.locationKinds.includes(loc.kind) &&
      !existingNames.has(`${loc.name}${tpl.name}`) &&
      !existingNames.has(tpl.name),
  );
  const unusedGlobally = eligibleByLocation.filter(
    (tpl) => !existingGroups.some((g) => g.name.endsWith(tpl.name)),
  );
  const candidates = unusedGlobally.length > 0 ? unusedGlobally : eligibleByLocation;
  if (candidates.length === 0) {
    return { save, groupCard: null, traitCard: null };
  }

  const [chosen, nextRng] = pickOne(save.rngState, candidates);
  let nextSave: WorldSave = { ...save, rngState: nextRng };

  const groupRes = upsertGroupCard(nextSave, {
    name: `${loc.name}${chosen.name}`,
    locationId: loc.id,
    locationName: loc.name,
    sharedTraits: chosen.sharedTraits,
    description: chosen.description,
    attitudeNote: chosen.attitudeNote,
    source: 'encounter',
  });
  nextSave = groupRes.save;

  // Bind an unaffiliated local NPC to this newly discovered group & grant the matching personal trait card
  const localNpc = pickNewGroupMember(nextSave, loc.id);
  let traitCard: PersonalTraitCard | null = null;
  if (localNpc) {
    nextSave = {
      ...nextSave,
      characters: {
        ...nextSave.characters,
        [localNpc.id]: {
          ...localNpc,
          groupIds: [groupRes.card.id],
        },
      },
    };
    const traitRes = upsertTraitCard(nextSave, {
      name: chosen.personalTraitName,
      characterId: localNpc.id,
      characterName: localNpc.name,
      summary: chosen.personalTraitSummary,
      behaviorGuide: chosen.personalTraitGuide,
      source: 'encounter',
    });
    nextSave = traitRes.save;
    traitCard = traitRes.card;
  } else {
    const traitRes = upsertTraitCard(nextSave, {
      name: chosen.personalTraitName,
      summary: chosen.personalTraitSummary,
      behaviorGuide: chosen.personalTraitGuide,
      source: 'encounter',
    });
    nextSave = traitRes.save;
    traitCard = traitRes.card;
  }

  nextSave = appendNarrative(
    nextSave,
    'event',
    `【发现新群体与特质卡片】你在${loc.name}结识了新群体「${groupRes.card.name}」（共同特征：${groupRes.card.sharedTraits.join('、')}），并收录个人特质「${traitCard.name}」。可在顶部「世界书 / 卡片」查看或修改。`,
  );

  return { save: nextSave, groupCard: groupRes.card, traitCard };
}

const traitCardBlueprintSchema = z.object({
  name: z.string().min(1).max(CODEX_LIMITS.traitName),
  summary: z.string().min(1).max(CODEX_LIMITS.traitSummary),
  behaviorGuide: z.string().min(1).max(CODEX_LIMITS.traitGuide),
});

/** Oldest a key NPC can be authored, in the setup form and in a template alike (createWorld clamps here too) */
const KEY_NPC_MAX_AGE = 85;

const keyNpcBlueprintSchema = z.object({
  id: z.string().optional(),
  name: z.string().min(1).max(20),
  gender: z.enum(['male', 'female']),
  age: z.number().int().min(14).max(KEY_NPC_MAX_AGE),
  socialClass: z.enum(['destitute', 'peasant', 'artisan', 'scholar', 'merchant', 'gentry']),
  occupation: z.string().min(1).max(20),
  locationHint: z.enum(['city', 'town', 'village']),
  appearance: z.string().max(80).default('面目清癯，衣衫整洁'),
  traits: z.array(z.string().min(1).max(16)).max(4).default(['沉稳']),
  goal: z.string().max(80).default('在此世立足图存'),
  secret: z.string().max(100).default('藏着一桩不愿提及的旧事'),
  groupName: z.string().max(CODEX_LIMITS.groupName).optional(),
  traitCards: z.array(traitCardBlueprintSchema).max(4).optional(),
});

const initialGroupBlueprintSchema = z.object({
  name: z.string().min(1).max(CODEX_LIMITS.groupName),
  sharedTraits: z
    .array(z.string().min(1).max(CODEX_LIMITS.groupTraitLength))
    .min(1)
    .max(CODEX_LIMITS.groupTraitCount),
  description: z.string().max(CODEX_LIMITS.groupDescription).optional(),
  attitudeNote: z.string().max(CODEX_LIMITS.groupAttitudeNote).optional(),
  locationHint: z.enum(['city', 'town', 'village', 'all']).optional(),
});

const worldBlueprintSchema = z.object({
  blueprintVersion: z.number().int().min(1).max(CURRENT_BLUEPRINT_VERSION).default(1),
  premise: z.string().default(''),
  longBackground: z.string().optional(),
  dynastyName: z.string().optional(),
  factions: z.string().optional(),
  customs: z.string().optional(),
  collectiveEthos: z.string().optional(),
  initialGroups: z.array(initialGroupBlueprintSchema).max(CODEX_LIMITS.blueprintGroups).optional(),
  commonTraits: z.array(z.string()).optional(),
  toneOverride: z.string().optional(),
  centralConflict: z.string().optional(),
  narrativeScale: z.enum(['restrained', 'earthy', 'grim']).optional(),
  narrativeTaboos: z.string().optional(),
  chaos: z.enum(['peaceful', 'unrest', 'chaotic']).optional(),
  supernatural: z.enum(['none', 'low']).optional(),
  keyNpcs: z.array(keyNpcBlueprintSchema).max(CODEX_LIMITS.blueprintKeyNpcs).optional(),
  traitCards: z.array(traitCardBlueprintSchema).max(CODEX_LIMITS.blueprintTraitCards).optional(),
  rumors: z.array(z.string()).max(4).optional(),
});

const clip = (text: string | undefined, max: number): string | undefined => {
  const trimmed = text?.trim().slice(0, max) ?? '';
  return trimmed || undefined;
};

function toTraitDefinition(t: TraitCardInput): TraitCardInput {
  return {
    name: t.name.trim().slice(0, CODEX_LIMITS.traitName),
    summary: t.summary.trim().slice(0, CODEX_LIMITS.traitSummary),
    behaviorGuide: t.behaviorGuide.trim().slice(0, CODEX_LIMITS.traitGuide),
  };
}

const isCompleteTraitDefinition = (t: TraitCardInput): boolean =>
  Boolean(t.name && t.summary && t.behaviorGuide);

/** Key NPC blueprint limits: four short trait names and the field lengths the setup form enforces */
const KEY_NPC_LIMITS = { name: 20, occupation: 20, appearance: 80, traitLength: 16, traitCount: 4, goal: 80, secret: 100 } as const;

/**
 * Brings a blueprint inside the import schema's limits so that an exported template always loads back.
 * Content written before the limits existed may be shortened here rather than rejected on import.
 */
function clampBlueprintInput(input: CustomWorldInput): CustomWorldInput {
  const traitCards = (input.traitCards ?? [])
    .slice(0, CODEX_LIMITS.blueprintTraitCards)
    .map(toTraitDefinition)
    .filter(isCompleteTraitDefinition);
  const keyNpcs = (input.keyNpcs ?? [])
    .slice(0, CODEX_LIMITS.blueprintKeyNpcs)
    .map((k) => {
      const traits = Array.from(
        new Set(
          k.traits
            .map((t) => t.trim().slice(0, KEY_NPC_LIMITS.traitLength))
            .filter(Boolean),
        ),
      ).slice(0, KEY_NPC_LIMITS.traitCount);
      const rawAge = Number.isFinite(k.age) ? Math.round(k.age) : 30;
      return {
        ...k,
        name: k.name.trim().slice(0, KEY_NPC_LIMITS.name),
        age: Math.max(14, Math.min(KEY_NPC_MAX_AGE, rawAge)),
        occupation: k.occupation.trim().slice(0, KEY_NPC_LIMITS.occupation),
        appearance: k.appearance.trim().slice(0, KEY_NPC_LIMITS.appearance),
        traits,
        goal: k.goal.trim().slice(0, KEY_NPC_LIMITS.goal),
        secret: k.secret.trim().slice(0, KEY_NPC_LIMITS.secret),
        groupName: clip(k.groupName, CODEX_LIMITS.groupName),
        // Only the descriptions of traits the NPC still carries travel along
        traitCards: (k.traitCards ?? [])
          .map(toTraitDefinition)
          .filter((t) => traits.includes(t.name) && isCompleteTraitDefinition(t))
          .slice(0, KEY_NPC_LIMITS.traitCount),
      };
    })
    .filter((k) => Boolean(k.name) && Boolean(k.occupation));

  return {
    premise: input.premise,
    longBackground: clip(input.longBackground, CODEX_LIMITS.longBackground),
    dynastyName: input.dynastyName,
    factions: input.factions,
    customs: input.customs,
    collectiveEthos: clip(input.collectiveEthos, CODEX_LIMITS.collectiveEthos),
    initialGroups: input.initialGroups
      ?.slice(0, CODEX_LIMITS.blueprintGroups)
      .map((g) => ({
        name: g.name.trim().slice(0, CODEX_LIMITS.groupName),
        sharedTraits: g.sharedTraits
          .map((t) => t.trim().slice(0, CODEX_LIMITS.groupTraitLength))
          .filter(Boolean)
          .slice(0, CODEX_LIMITS.groupTraitCount),
        description: clip(g.description, CODEX_LIMITS.groupDescription),
        attitudeNote: clip(g.attitudeNote, CODEX_LIMITS.groupAttitudeNote),
        locationHint: g.locationHint,
      }))
      .filter((g) => g.name && g.sharedTraits.length > 0),
    commonTraits: input.commonTraits,
    toneOverride: clip(input.toneOverride, CODEX_LIMITS.toneOverride),
    centralConflict: clip(input.centralConflict, CODEX_LIMITS.centralConflict),
    narrativeScale: input.narrativeScale,
    narrativeTaboos: clip(input.narrativeTaboos, CODEX_LIMITS.narrativeTaboos),
    chaos: input.chaos,
    supernatural: input.supernatural,
    keyNpcs,
    traitCards: traitCards.length > 0 ? traitCards : undefined,
    rumors: input.rumors?.slice(0, 4).map((r) => r.trim().slice(0, 100)).filter(Boolean),
  };
}

export function exportWorldBlueprintJson(input: CustomWorldInput): string {
  return JSON.stringify(
    {
      blueprintVersion: CURRENT_BLUEPRINT_VERSION,
      ...clampBlueprintInput(input),
    },
    null,
    2,
  );
}

/**
 * Snapshots what the player authored in a running world as a template: groups, key NPCs with their trait
 * cards, world-wide trait definitions and the story directives. The opening-setup parts are read from the
 * characters and cards as they are now, not from what was typed at the start.
 */
export function buildWorldBlueprintFromSave(save: WorldSave): CustomWorldInput {
  const custom = save.customBackground;
  const directives = save.storyDirectives;
  const groupNames = new Map((save.groupCards ?? []).map((g) => [g.id, g.name]));
  const locationKinds = new Map(save.map.locations.map((l) => [l.id, l.kind]));
  const authored = custom?.keyNpcs ?? [];
  const keyNpcChars = Object.values(save.characters).filter((c) => c.isKeyNpc);
  const matchedIds = new Set<string>();
  const orderedPairs: Array<{ char: Character; original?: KeyNpcInput }> = [];
  for (const k of authored) {
    const found = keyNpcChars.find((c) => !matchedIds.has(c.id) && c.name === k.name);
    if (found) {
      matchedIds.add(found.id);
      orderedPairs.push({ char: found, original: k });
    }
  }
  for (const c of keyNpcChars) {
    if (!matchedIds.has(c.id)) {
      orderedPairs.push({ char: c });
    }
  }

  const keyNpcs: KeyNpcInput[] = orderedPairs.map(({ char: c, original }) => {
    const traits = c.traits.slice(0, 4);
    const homeKind = locationKinds.get(c.homeLocationId);
    const rawAge = original?.age ?? save.year - c.birthYear;
    return {
      name: c.name,
      gender: c.gender,
      age: Math.max(14, Math.min(KEY_NPC_MAX_AGE, Number.isFinite(rawAge) ? Math.round(rawAge) : 30)),
      socialClass: c.socialClass,
      occupation: c.occupation,
      locationHint:
        original?.locationHint ?? (homeKind === 'town' || homeKind === 'village' ? homeKind : 'city'),
      appearance: c.appearance,
      traits,
      goal: c.goal,
      secret: c.secret,
      groupName: c.groupIds?.map((gid) => groupNames.get(gid)).find((n) => Boolean(n)),
      traitCards: (save.traitCards ?? [])
        .filter((t) => t.characterId === c.id && traits.includes(t.name))
        .map((t) => ({ name: t.name, summary: t.summary, behaviorGuide: t.behaviorGuide })),
    };
  });

  const toSettlementHint = (locationId?: string): InitialGroupInput['locationHint'] => {
    const kind = locationId ? locationKinds.get(locationId) : undefined;
    return kind === 'city' || kind === 'town' || kind === 'village' ? kind : 'all';
  };

  return {
    premise: custom?.premise ?? '',
    longBackground: directives?.longBackground || undefined,
    dynastyName: custom?.dynastyName,
    factions: Array.from(new Set(save.factions)).join('、'),
    // Only the part the player added: the preset's own customs come back with the preset on import
    customs: custom?.customs,
    collectiveEthos: directives?.collectiveEthos || undefined,
    initialGroups: (save.groupCards ?? []).map((g) => ({
      name: g.name,
      sharedTraits: g.sharedTraits,
      description: g.description,
      attitudeNote: g.attitudeNote,
      locationHint: toSettlementHint(g.locationId),
    })),
    toneOverride: directives?.toneOverride,
    centralConflict: directives?.centralConflict,
    narrativeScale: directives?.narrativeScale,
    narrativeTaboos: directives?.narrativeTaboos,
    chaos: save.chaos,
    supernatural: save.supernatural === 'low' ? 'low' : 'none',
    keyNpcs,
    traitCards: (save.traitCards ?? [])
      .filter((t) => !t.characterId)
      .map((t) => ({ name: t.name, summary: t.summary, behaviorGuide: t.behaviorGuide })),
    rumors: custom?.rumors,
  };
}

export function parseWorldBlueprintJson(jsonText: string): CustomWorldInput {
  let raw: unknown;
  try {
    raw = JSON.parse(jsonText);
  } catch {
    throw new Error('设定模板不是有效的 JSON 文件。');
  }
  const version = (raw as { blueprintVersion?: unknown } | null)?.blueprintVersion;
  if (typeof version === 'number' && version > CURRENT_BLUEPRINT_VERSION) {
    throw new Error(`设定模板版本过新（v${version}），当前程序只支持到 v${CURRENT_BLUEPRINT_VERSION}。`);
  }
  const parsed = worldBlueprintSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(`设定模板校验失败（${issue?.path.join('.') || '根节点'}）：${issue?.message}`);
  }
  const d = parsed.data;
  return {
    premise: d.premise,
    longBackground: clip(d.longBackground, CODEX_LIMITS.longBackground),
    dynastyName: d.dynastyName,
    factions: d.factions,
    customs: d.customs,
    collectiveEthos: clip(d.collectiveEthos, CODEX_LIMITS.collectiveEthos),
    initialGroups: d.initialGroups as InitialGroupInput[] | undefined,
    commonTraits: d.commonTraits,
    toneOverride: clip(d.toneOverride, CODEX_LIMITS.toneOverride),
    centralConflict: clip(d.centralConflict, CODEX_LIMITS.centralConflict),
    narrativeScale: d.narrativeScale,
    narrativeTaboos: clip(d.narrativeTaboos, CODEX_LIMITS.narrativeTaboos),
    chaos: d.chaos,
    supernatural: d.supernatural,
    keyNpcs: d.keyNpcs as KeyNpcInput[] | undefined,
    traitCards: d.traitCards as TraitCardInput[] | undefined,
    rumors: d.rumors,
  };
}
