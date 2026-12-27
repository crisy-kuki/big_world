export type AttributeKey = 'physique' | 'agility' | 'mind' | 'charm';

export type SkillKey =
  | 'combat'
  | 'stealth'
  | 'perception'
  | 'persuasion'
  | 'medicine'
  | 'survival'
  | 'lore'
  | 'craft'
  | 'trade'
  | 'intimidate';

export type Gender = 'male' | 'female';

export type SocialClass =
  | 'destitute'
  | 'peasant'
  | 'artisan'
  | 'scholar'
  | 'merchant'
  | 'gentry';

export type RelationshipType =
  | 'parent'
  | 'child'
  | 'sibling'
  | 'spouse'
  | 'sworn'
  | 'friend'
  | 'mentor'
  | 'apprentice'
  | 'rival'
  | 'creditor'
  | 'benefactor'
  | 'acquaintance';

export interface Relationship {
  targetId: string;
  type: RelationshipType;
  affinity: number; // -100 ~ 100
}

export interface Condition {
  id: string;
  name: string;
  kind: 'acute' | 'chronic' | 'scar';
  maxHpPenalty: number;
  attributePenalty?: Partial<Record<AttributeKey, number>>;
  remainingDays?: number;
}

export interface Item {
  id: string;
  name: string;
  category: 'heirloom' | 'tool' | 'medicine' | 'valuables' | 'quest' | 'misc';
  value: number;
  description: string;
  originCharacterId?: string;
}

export type SearchAction = 'letter' | 'records' | 'contacts' | 'home' | 'hide' | 'report' | 'memorial';

export interface KinSearch {
  name: string;
  startedYear: number;
  originId: string;
  homeId: string;
  archiveId: string;
  refugeId: string;
  stage: 'archive' | 'refuge' | 'resolved';
  evidence?: 'roster' | 'witness' | 'rumor';
  ending?: 'home' | 'hide' | 'report' | 'memorial';
}

export interface Wish {
  id: string;
  title: string;
  description: string;
  kind: 'find_kin' | 'wealth' | 'renown' | 'avenge' | 'relic' | 'peace';
  targetNpcId?: string;
  targetAmount?: number;
  search?: KinSearch;
  completed: boolean;
}

export interface NpcTrouble {
  kind: 'debt' | 'rival' | 'secret' | 'feud';
  summary: string;
  amount?: number;
  relatedNpcId?: string;
}

export interface BackgroundCard {
  title: string;
  originSummary: string;
  childhoodHighlights: string[];
  closeNpcIds: string[];
  starterNote: string;
}

export interface DeathInfo {
  year: number;
  locationId: string;
  cause: string;
}

export type Attributes = Record<AttributeKey, number>;
export type Skills = Record<SkillKey, number>;
export type SkillProgress = Partial<Record<SkillKey, number>>;

export type Trade = 'craft' | 'trade' | 'medicine' | 'lore' | 'combat' | 'survival' | 'persuasion';

export interface Career {
  trade: Trade;
  jobs: number;
  baseId?: string;
  sponsorId?: string;
}

export interface Character {
  id: string;
  name: string;
  gender: Gender;
  birthYear: number;
  appearance: string;
  family: {
    parentIds: string[];
    siblingIds: string[];
    spouseId?: string;
    childIds: string[];
  };
  socialClass: SocialClass;
  homeLocationId: string;
  locationId: string;
  occupation: string;
  career?: Career;
  attributes: Attributes;
  skills: Skills;
  skillProgress: SkillProgress;
  hp: number;
  maxHp: number;
  conditions: Condition[];
  traits: string[];
  goal: string;
  secret: string;
  relationships: Relationship[];
  inventory: Item[];
  money: number;
  reputation: number; // -100 ~ 100
  wish?: Wish;
  fatePoints: number;
  trouble?: NpcTrouble;
  backgroundCard?: BackgroundCard;
  status: 'alive' | 'dead';
  deathInfo?: DeathInfo;
  depth: 'full' | 'shallow';
  isPlayerControlled: boolean;
  isKeyNpc?: boolean;
  groupIds?: string[];
  generation?: number;
  retired?: boolean;
  retiredYear?: number;
  retiredLocationId?: string;
  retiredPartingWords?: string;
  retiredHeirloomName?: string;
}
