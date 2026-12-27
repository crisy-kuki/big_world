import type { EraPack } from '@/types/era';
import type { WorldSave } from '@/types/world';
import { LOCATION_STATUS_TAG_META } from './constants';
import { hashSeed, pickOne } from './prng';

export type OracleEraStyle = 'ancient' | 'folklore' | 'republic';
export type OracleKind = 'rumor' | 'building' | 'travel' | 'passing_years';

export interface OracleWordTable {
  actions: readonly string[];
  motifs: readonly string[];
}

export interface OracleEntry {
  eraStyle: OracleEraStyle;
  kind: OracleKind;
  actionWord: string;
  motifWord: string;
  pairLabel: string;
  text: string;
}

export const ORACLE_TABLES: Record<OracleEraStyle, OracleWordTable> = {
  ancient: {
    actions: [
      '失窃', '暗渡', '封口', '争产', '夜叩', '易帜',
      '坠井', '私铸', '假托', '换账', '设局', '追缉',
      '焚契', '截镖', '隐匿', '报讯', '倒戈', '绝交',
    ],
    motifs: [
      '盐引', '旧印', '家书', '渡船', '药单', '碑铭',
      '仓粮', '典契', '残图', '香灰', '族谱', '戏班',
      '官凭', '铜镜', '银匣', '马牌', '茶砖', '断刀',
    ],
  },
  folklore: {
    actions: [
      '借寿', '夜哭', '惊魂', '封门', '化影', '错嫁',
      '引渡', '镇煞', '移棺', '窃符', '招魂', '反噬',
      '破戒', '索债', '留印', '迷途', '焚香', '显圣',
    ],
    motifs: [
      '冥帖', '纸扎', '镇符', '古井', '尸灯', '阴契',
      '旱魃', '狐冢', '哭碑', '残香', '红线', '戏面',
      '骨铃', '封棺', '槐荫', '渡魂船', '旧神像', '镇妖钉',
    ],
  },
  republic: {
    actions: [
      '截电', '走私', '暗杀', '掉包', '勒索', '叛逃',
      '查封', '窃卷', '假冒', '洗账', '设伏', '通缉',
      '纵火', '灭口', '密会', '揭露', '买通', '失踪',
    ],
    motifs: [
      '密电', '船票', '洋行账', '胶卷', '手枪', '巡捕证',
      '租界契', '黑烟', '样稿', '码头箱', '银元券', '戏票',
      '当票', '暗语信', '怀表', '旗袍扣', '汽车牌', '封条',
    ],
  },
};

export function resolveOracleEraStyle(pack: EraPack, save?: WorldSave): OracleEraStyle {
  if (pack.id.includes('republic')) return 'republic';
  if (
    pack.id.includes('folklore') ||
    save?.supernatural === 'low' ||
    save?.supernatural === 'high'
  ) {
    return 'folklore';
  }
  return 'ancient';
}

function buildContextAnchor(save: WorldSave): {
  locName: string;
  groupName: string;
  statusNote: string;
  factHint: string;
} {
  const pc = save.characters[save.activeCharacterId];
  const loc = save.map.locations.find((l) => l.id === pc?.locationId) ?? save.map.locations[0];
  const locName = loc?.name?.trim() || '本地';
  const localGroup = (save.groupCards ?? []).find((g) => g.locationId === loc?.id && g.name.trim());
  const groupName = localGroup?.name?.trim() || save.factions.find((f) => f.trim())?.trim() || '本地行帮';
  const statusTag = loc?.statusTags?.[0];
  const statusNote = statusTag ? LOCATION_STATUS_TAG_META[statusTag]?.label ?? '' : '';
  const localFact = [...save.facts].reverse().find((f) => f.locationId === loc?.id) ?? save.facts[save.facts.length - 1];
  const factHint = localFact ? localFact.summary.slice(0, 22) : '';
  return { locName, groupName, statusNote, factHint };
}

function composeOracleText(
  kind: OracleKind,
  actionWord: string,
  motifWord: string,
  eraStyle: OracleEraStyle,
  anchor: ReturnType<typeof buildContextAnchor>,
): string {
  const pair = `${actionWord} · ${motifWord}`;
  const statusBit = anchor.statusNote ? `正值${anchor.statusNote}，` : '';
  if (kind === 'rumor') {
    if (eraStyle === 'folklore') {
      return `近日${anchor.locName}${statusBit}竟传出「${pair}」的怪谈——有人信誓旦旦说「${anchor.groupName}」已暗中插手查探。`;
    }
    if (eraStyle === 'republic') {
      return `${anchor.locName}报馆私底下压着一则「${pair}」的消息，${statusBit}听说「${anchor.groupName}」的人昨夜已连夜赶去封口。`;
    }
    return `${anchor.locName}${statusBit}茶肆里正悄悄议论一桩「${pair}」的奇闻，众人皆猜与「${anchor.groupName}」脱不了干系。`;
  }
  if (kind === 'building') {
    const tail = anchor.factHint ? `，连带又扯出早先「${anchor.factHint}」那段旧账` : '';
    return `坐定不多时，隔桌压低嗓子聊起「${pair}」的动向${tail}，听得人心头一动。`;
  }
  if (kind === 'travel') {
    return `途经${anchor.locName}外道时，偶见行客匆匆议论「${pair}」的风声，路上气氛颇为微妙。`;
  }
  return `流年风物：${anchor.locName}一带曾闹出「${pair}」的市井插曲，一度成为「${anchor.groupName}」酒后谈资。`;
}

/**
 * Deterministic Ironsworn-style Oracle roller that advances `save.rngState`
 * so consecutive rumor/building inquiries stay varied across generations.
 */
export function rollOraclePrompt(
  save: WorldSave,
  pack: EraPack,
  kind: OracleKind,
): { save: WorldSave; entry: OracleEntry } {
  const eraStyle = resolveOracleEraStyle(pack, save);
  const table = ORACLE_TABLES[eraStyle];
  const [actionWord, r1] = pickOne(save.rngState, table.actions);
  const [motifWord, r2] = pickOne(r1, table.motifs);
  const anchor = buildContextAnchor(save);
  const entry: OracleEntry = {
    eraStyle,
    kind,
    actionWord,
    motifWord,
    pairLabel: `${actionWord}·${motifWord}`,
    text: composeOracleText(kind, actionWord, motifWord, eraStyle, anchor),
  };
  return {
    save: { ...save, rngState: r2 },
    entry,
  };
}

/**
 * Read-only oracle seed for AI context slices (never mutates `save.rngState`).
 */
export function peekOracleSeed(save: WorldSave, pack: EraPack): string {
  const eraStyle = resolveOracleEraStyle(pack, save);
  const table = ORACLE_TABLES[eraStyle];
  const pc = save.characters[save.activeCharacterId];
  const seed = `${save.id}:${save.year}:${save.season}:${pc?.locationId ?? ''}:${save.narrativeLog.length}`;
  const h1 = hashSeed(`${seed}:act`);
  const h2 = hashSeed(`${seed}:mot`);
  return `${table.actions[h1 % table.actions.length]} × ${table.motifs[h2 % table.motifs.length]}`;
}
