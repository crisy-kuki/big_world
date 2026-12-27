import type { Character, RelationshipType } from '@/types/character';
import type { WorldSave } from '@/types/world';
import { RELATIONSHIP_TYPE_LABELS } from './constants';

export type RelationCategory = 'kin' | 'bond' | 'friendly' | 'conflict';
export type RelationGraphMode = 'ego' | 'lineage' | 'local';

export interface RelationCategoryMeta {
  label: string;
  color: string;
  shortDesc: string;
}

export const RELATION_CATEGORY_META: Record<RelationCategory, RelationCategoryMeta> = {
  kin: { label: '血脉姻亲', color: '#b84a39', shortDesc: '双亲、子女、手足、配偶' },
  bond: { label: '师承义结', color: '#c48b28', shortDesc: '师长、徒弟、义亲、恩人、传承' },
  friendly: { label: '友善往来', color: '#3d7a5a', shortDesc: '挚友、相识' },
  conflict: { label: '恩怨纠葛', color: '#703d7d', shortDesc: '宿敌、债主' },
};

export const ALL_RELATION_CATEGORIES: readonly RelationCategory[] = [
  'kin',
  'bond',
  'friendly',
  'conflict',
];

export function getRelationCategory(type: RelationshipType): RelationCategory {
  if (type === 'parent' || type === 'child' || type === 'sibling' || type === 'spouse') {
    return 'kin';
  }
  if (type === 'mentor' || type === 'apprentice' || type === 'sworn' || type === 'benefactor') {
    return 'bond';
  }
  if (type === 'rival' || type === 'creditor') {
    return 'conflict';
  }
  return 'friendly';
}

export function isDeepOrConflictType(type: RelationshipType | 'buried' | 'generation'): boolean {
  return type !== 'acquaintance' && type !== 'friend';
}

const RELATION_PRIORITY: Record<RelationshipType, number> = {
  spouse: 100,
  parent: 95,
  child: 95,
  sibling: 90,
  mentor: 85,
  apprentice: 85,
  sworn: 82,
  benefactor: 72,
  rival: 68,
  creditor: 65,
  friend: 45,
  acquaintance: 20,
};

export interface CanonicalRelationEdge {
  id: string;
  sourceId: string;
  targetId: string;
  type: RelationshipType | 'buried' | 'generation';
  category: RelationCategory;
  /** Label describing the edge in general (or source -> target when directed) */
  label: string;
  directed: boolean;
  affinity: number;
  syntheticKind?: 'buried' | 'generation';
}

export interface GraphNode {
  id: string;
  name: string;
  occupation: string;
  status: 'alive' | 'dead';
  ageOrLifespan: number;
  locationId: string;
  locationName: string;
  groupNames: string[];
  traits: string[];
  isActivePc: boolean;
  isFocus: boolean;
  isKeyNpc: boolean;
  protagonistGen?: number;
  ring: 0 | 1 | 2;
  /** Which 1-hop node(s) connect this 2-hop node in ego mode */
  bridgeIds: string[];
  x: number;
  y: number;
}

export interface GraphEdge extends CanonicalRelationEdge {
  /** Edge connects focus (ring 0) to ring 1, vs ring 1 to ring 2 / cross-edge */
  isDirectToFocus: boolean;
}

export interface RelationGraphOptions {
  mode: RelationGraphMode;
  focusId?: string;
  locationId?: string;
  groupId?: string;
  showDeceased?: boolean;
  deepOrConflictOnly?: boolean;
  categories?: RelationCategory[];
  searchQuery?: string;
  maxNodes?: number;
}

export interface RelationGraphResult {
  mode: RelationGraphMode;
  focusId: string;
  width: number;
  height: number;
  nodes: GraphNode[];
  edges: GraphEdge[];
  matchedSearchIds: string[];
  totalAvailableNodes: number;
  truncatedCount: number;
  generationColumns?: Array<{ generation: number; x: number; label: string }>;
}

export interface MutualAcquaintanceInfo {
  bridgeNpcId: string;
  bridgeName: string;
  pcRelLabel: string;
  targetRelLabel: string;
  combinedAffinity: number;
}

const GRAPH_WIDTH = 680;
const GRAPH_HEIGHT = 460;
const CENTER_X = GRAPH_WIDTH / 2;
const CENTER_Y = GRAPH_HEIGHT / 2;

function pairKey(a: string, b: string): string {
  return a < b ? `${a}::${b}` : `${b}::${a}`;
}

function getEdgeLabelForType(type: RelationshipType | 'buried' | 'generation'): string {
  if (type === 'parent' || type === 'child') return '双亲 → 子女';
  if (type === 'mentor' || type === 'apprentice') return '师长 → 徒弟';
  if (type === 'buried') return '收殓立坟';
  if (type === 'generation') return '世代传承';
  return RELATIONSHIP_TYPE_LABELS[type] ?? type;
}

/**
 * Describes an edge's relation label from the perspective of a specific viewer (e.g. "子女" if viewer is parent).
 */
export function getDirectedLabelFrom(edge: CanonicalRelationEdge, viewerId: string): string {
  if (edge.type === 'parent' || edge.type === 'child') {
    if (edge.sourceId === viewerId) return '子女';
    if (edge.targetId === viewerId) return '双亲';
    return '血亲';
  }
  if (edge.type === 'mentor' || edge.type === 'apprentice') {
    if (edge.sourceId === viewerId) return '徒弟';
    if (edge.targetId === viewerId) return '师长';
    return '师徒';
  }
  return edge.label;
}

/**
 * Extracts all deduplicated canonical edges across save.characters (relationships + family + trace burials).
 */
export function extractCanonicalEdges(
  save: WorldSave,
  options?: { includeBurialLinks?: boolean },
): CanonicalRelationEdge[] {
  const edgeMap = new Map<
    string,
    {
      sourceId: string;
      targetId: string;
      type: RelationshipType | 'buried' | 'generation';
      directed: boolean;
      priority: number;
      affinities: number[];
      hasExplicitAffinity: boolean;
      syntheticKind?: 'buried' | 'generation';
    }
  >();

  const chars = save.characters;

  const consider = (
    fromId: string,
    toId: string,
    rawType: RelationshipType,
    affinity: number,
    isBackfill = false,
  ) => {
    if (fromId === toId || !chars[fromId] || !chars[toId]) return;
    const key = pairKey(fromId, toId);
    const prio = RELATION_PRIORITY[rawType] ?? 10;

    // Normalize asymmetric relationships so sourceId is always the senior (parent / mentor)
    let sourceId = fromId < toId ? fromId : toId;
    let targetId = fromId < toId ? toId : fromId;
    let canonicalType: RelationshipType = rawType;
    let directed = false;

    if (rawType === 'parent') {
      // fromId says "toId is my parent" -> toId is senior
      sourceId = toId;
      targetId = fromId;
      canonicalType = 'parent';
      directed = true;
    } else if (rawType === 'child') {
      // fromId says "toId is my child" -> fromId is senior
      sourceId = fromId;
      targetId = toId;
      canonicalType = 'parent';
      directed = true;
    } else if (rawType === 'mentor') {
      // fromId says "toId is my mentor" -> toId is senior
      sourceId = toId;
      targetId = fromId;
      canonicalType = 'mentor';
      directed = true;
    } else if (rawType === 'apprentice') {
      // fromId says "toId is my apprentice" -> fromId is senior
      sourceId = fromId;
      targetId = toId;
      canonicalType = 'mentor';
      directed = true;
    }

    const existing = edgeMap.get(key);
    if (!existing) {
      edgeMap.set(key, {
        sourceId,
        targetId,
        type: canonicalType,
        directed,
        priority: prio,
        affinities: [affinity],
        hasExplicitAffinity: !isBackfill,
      });
    } else {
      if (!isBackfill) {
        if (!existing.hasExplicitAffinity) {
          existing.affinities = [affinity];
          existing.hasExplicitAffinity = true;
        } else {
          existing.affinities.push(affinity);
        }
      } else if (!existing.hasExplicitAffinity) {
        existing.affinities.push(affinity);
      }
      if (prio > existing.priority) {
        existing.sourceId = sourceId;
        existing.targetId = targetId;
        existing.type = canonicalType;
        existing.directed = directed;
        existing.priority = prio;
      }
    }
  };

  for (const ch of Object.values(chars)) {
    for (const rel of ch.relationships) {
      consider(ch.id, rel.targetId, rel.type, rel.affinity, false);
    }
    // Backfill from family fields in case older saves omitted reciprocal relationship entries
    for (const pid of ch.family.parentIds) {
      consider(ch.id, pid, 'parent', 70, true);
    }
    for (const cid of ch.family.childIds) {
      consider(ch.id, cid, 'child', 70, true);
    }
    for (const sid of ch.family.siblingIds) {
      consider(ch.id, sid, 'sibling', 60, true);
    }
    if (ch.family.spouseId) {
      consider(ch.id, ch.family.spouseId, 'spouse', 75, true);
    }
  }

  if (options?.includeBurialLinks !== false) {
    for (const tr of save.traces) {
      if (
        tr.buriedByNpcId &&
        tr.buriedByNpcId !== tr.ownerCharacterId &&
        chars[tr.buriedByNpcId] &&
        chars[tr.ownerCharacterId]
      ) {
        const key = pairKey(tr.buriedByNpcId, tr.ownerCharacterId);
        if (!edgeMap.has(key)) {
          edgeMap.set(key, {
            sourceId: tr.buriedByNpcId,
            targetId: tr.ownerCharacterId,
            type: 'buried',
            directed: true,
            priority: 55,
            affinities: [50],
            hasExplicitAffinity: false,
            syntheticKind: 'buried',
          });
        }
      }
    }
  }

  return Array.from(edgeMap.entries()).map(([key, e]) => {
    const avgAff =
      e.affinities.length > 0
        ? Math.round(e.affinities.reduce((s, v) => s + v, 0) / e.affinities.length)
        : 0;
    const category: RelationCategory =
      e.type === 'buried' || e.type === 'generation' ? 'bond' : getRelationCategory(e.type);
    return {
      id: `edge_${key}`,
      sourceId: e.sourceId,
      targetId: e.targetId,
      type: e.type,
      category,
      label: getEdgeLabelForType(e.type),
      directed: e.directed,
      affinity: avgAff,
      syntheticKind: e.syntheticKind,
    };
  });
}

function getProtagonistGenerations(save: WorldSave): Map<string, number> {
  const map = new Map<string, number>();
  for (const bio of save.biographies) {
    map.set(bio.characterId, bio.generation);
  }
  for (const ch of Object.values(save.characters)) {
    if (ch.generation !== undefined && !map.has(ch.id)) {
      map.set(ch.id, ch.generation);
    }
  }
  const active = save.characters[save.activeCharacterId];
  if (active && !map.has(active.id)) {
    map.set(active.id, active.generation ?? save.generation);
  }
  return map;
}

/**
 * Finds a shared strong-bond acquaintance between `pcId` and `targetNpcId` when they are not yet closely bonded.
 * Used both for character dossier explanations and as a unified "故人引荐" 2d20 advantage source.
 */
export function findMutualAcquaintance(
  save: WorldSave,
  pcId: string,
  targetNpcId: string,
): MutualAcquaintanceInfo | null {
  const pc = save.characters[pcId];
  const target = save.characters[targetNpcId];
  if (!pc || !target || pc.id === target.id) return null;

  const edges = extractCanonicalEdges(save, { includeBurialLinks: false });

  // No mutual-acquaintance bonus when already closely bonded OR hostile/in conflict
  const direct = edges.find(
    (e) =>
      (e.sourceId === pcId && e.targetId === targetNpcId) ||
      (e.targetId === pcId && e.sourceId === targetNpcId),
  );
  if (
    direct &&
    (direct.category === 'conflict' ||
      direct.affinity < 0 ||
      direct.affinity >= 50 ||
      ['parent', 'child', 'sibling', 'spouse', 'sworn', 'mentor', 'apprentice'].includes(direct.type))
  ) {
    return null;
  }
  const isStrongPositive = (e: CanonicalRelationEdge): boolean => {
    if (e.category === 'conflict') return false;
    if (e.category === 'kin' || e.category === 'bond') return e.affinity >= 35;
    return e.affinity >= 50;
  };

  const pcMap = new Map<string, CanonicalRelationEdge>();
  const targetMap = new Map<string, CanonicalRelationEdge>();
  for (const e of edges) {
    if (!isStrongPositive(e)) continue;
    if (e.sourceId === pcId) pcMap.set(e.targetId, e);
    else if (e.targetId === pcId) pcMap.set(e.sourceId, e);
    if (e.sourceId === targetNpcId) targetMap.set(e.targetId, e);
    else if (e.targetId === targetNpcId) targetMap.set(e.sourceId, e);
  }

  let best: MutualAcquaintanceInfo | null = null;
  for (const [bridgeId, pcEdge] of pcMap.entries()) {
    if (bridgeId === targetNpcId) continue;
    const tEdge = targetMap.get(bridgeId);
    if (!tEdge) continue;
    const bridgeChar = save.characters[bridgeId];
    if (!bridgeChar || bridgeChar.status !== 'alive') continue;
    const combined = pcEdge.affinity + tEdge.affinity;
    if (!best || combined > best.combinedAffinity) {
      best = {
        bridgeNpcId: bridgeId,
        bridgeName: bridgeChar.name,
        pcRelLabel: getDirectedLabelFrom(pcEdge, pcId),
        targetRelLabel: getDirectedLabelFrom(tEdge, targetNpcId),
        combinedAffinity: combined,
      };
    }
  }

  return best;
}

export function describeRelationshipToPlayer(save: WorldSave, targetId: string): string {
  const pc = save.characters[save.activeCharacterId];
  const target = save.characters[targetId];
  if (!pc || !target) return '暂无关联记录';
  if (pc.id === target.id) return '当世主角本人';

  const edges = extractCanonicalEdges(save, { includeBurialLinks: true });
  const direct = edges.find(
    (e) =>
      (e.sourceId === pc.id && e.targetId === target.id) ||
      (e.targetId === pc.id && e.sourceId === target.id),
  );
  if (direct) {
    const label = getDirectedLabelFrom(direct, pc.id);
    if (direct.syntheticKind === 'buried') {
      return `直接渊源：曾有「${label}」之缘`;
    }
    return `直接渊源：你的「${label}」（好感 ${direct.affinity}）`;
  }

  const mutual = findMutualAcquaintance(save, pc.id, target.id);
  if (mutual) {
    return `间接渊源：与你的${mutual.pcRelLabel}「${mutual.bridgeName}」相熟（对方${mutual.targetRelLabel}），交涉/商贸时可享「故人引荐」优势`;
  }

  // Fallback generic 2-hop connection (even if below 50 affinity or conflict)
  const adj = new Map<string, CanonicalRelationEdge[]>();
  for (const e of edges) {
    if (!adj.has(e.sourceId)) adj.set(e.sourceId, []);
    if (!adj.has(e.targetId)) adj.set(e.targetId, []);
    adj.get(e.sourceId)!.push(e);
    adj.get(e.targetId)!.push(e);
  }
  const pcNeighbors = new Map<string, CanonicalRelationEdge>();
  for (const e of adj.get(pc.id) ?? []) {
    const other = e.sourceId === pc.id ? e.targetId : e.sourceId;
    pcNeighbors.set(other, e);
  }
  for (const e of adj.get(target.id) ?? []) {
    const bridgeId = e.sourceId === target.id ? e.targetId : e.sourceId;
    const pcEdge = pcNeighbors.get(bridgeId);
    if (pcEdge && save.characters[bridgeId]) {
      return `二跳关联：经由「${save.characters[bridgeId].name}」（你的${getDirectedLabelFrom(pcEdge, pc.id)}）相连`;
    }
  }

  return '暂未结交，尚无直接往来';
}

function makeGraphNode(
  save: WorldSave,
  ch: Character,
  protagonistGens: Map<string, number>,
  locNames: Map<string, string>,
  groupNamesMap: Map<string, string>,
  focusId: string,
  ring: 0 | 1 | 2,
  bridgeIds: string[],
  x: number,
  y: number,
): GraphNode {
  const ageOrLifespan =
    ch.status === 'dead' && ch.deathInfo
      ? Math.max(0, ch.deathInfo.year - ch.birthYear)
      : Math.max(0, save.year - ch.birthYear);
  return {
    id: ch.id,
    name: ch.name,
    occupation: ch.occupation,
    status: ch.status,
    ageOrLifespan,
    locationId: ch.locationId,
    locationName: locNames.get(ch.locationId) ?? '外地',
    groupNames: (ch.groupIds ?? [])
      .map((gid) => groupNamesMap.get(gid))
      .filter((n): n is string => Boolean(n)),
    traits: ch.traits.slice(0, 4),
    isActivePc: ch.id === save.activeCharacterId,
    isFocus: ch.id === focusId,
    isKeyNpc: Boolean(ch.isKeyNpc),
    protagonistGen: protagonistGens.get(ch.id),
    ring,
    bridgeIds,
    x: Math.round(x),
    y: Math.round(y),
  };
}

function spreadAnglesWithMinGap(
  desiredAngles: Array<{ id: string; angle: number }>,
  minGap: number,
): Map<string, number> {
  const n = desiredAngles.length;
  if (n === 0) return new Map();

  const TAU = Math.PI * 2;
  const normalize = (a: number) => ((a % TAU) + TAU) % TAU;
  const sorted = desiredAngles
    .map((item) => ({ id: item.id, angle: normalize(item.angle) }))
    .sort((a, b) => a.angle - b.angle || a.id.localeCompare(b.id));

  const out = new Map<string, number>();
  if (n === 1) {
    out.set(sorted[0].id, sorted[0].angle);
    return out;
  }

  const effectiveGap = Math.min(minGap, TAU / n);
  if (n * effectiveGap >= TAU - 1e-6) {
    const start = sorted[0].angle;
    for (let i = 0; i < n; i++) {
      out.set(sorted[i].id, start + (TAU * i) / n);
    }
    return out;
  }

  // Cut the circle at its largest angular gap so linear relaxation never collides across 0/2π
  let largestGap = -1;
  let cutStart = 0;
  for (let i = 0; i < n; i++) {
    const curr = sorted[i].angle;
    const next = i + 1 < n ? sorted[i + 1].angle : sorted[0].angle + TAU;
    const gap = next - curr;
    if (gap > largestGap) {
      largestGap = gap;
      cutStart = (i + 1) % n;
    }
  }

  const ordered: Array<{ id: string; angle: number }> = [];
  const base = sorted[cutStart].angle;
  for (let k = 0; k < n; k++) {
    const item = sorted[(cutStart + k) % n];
    const rel = item.angle >= base ? item.angle - base : item.angle + TAU - base;
    ordered.push({ id: item.id, angle: rel });
  }

  const placed = ordered.map((o) => o.angle);
  for (let i = 1; i < n; i++) {
    if (placed[i] - placed[i - 1] < effectiveGap) {
      placed[i] = placed[i - 1] + effectiveGap;
    }
  }

  // If pushed past the available span (TAU - effectiveGap), compress monotonically backwards from the end
  const maxEnd = TAU - effectiveGap;
  if (placed[n - 1] > maxEnd) {
    placed[n - 1] = maxEnd;
    for (let i = n - 2; i >= 0; i--) {
      if (placed[i + 1] - placed[i] < effectiveGap) {
        placed[i] = placed[i + 1] - effectiveGap;
      }
    }
  }

  for (let i = 0; i < n; i++) {
    out.set(ordered[i].id, base + placed[i]);
  }
  return out;
}

/**
 * Builds a deterministic, overlap-free SVG layout for all 3 Taiwu-inspired graph modes:
 * 1) 'ego' (1~2 hop radial star rings around any chosen character)
 * 2) 'lineage' (multi-generation protagonist timeline + kin/bond/burial branches)
 * 3) 'local' (characters at a settlement or within a chosen GroupCard)
 */
export function buildRelationGraph(
  save: WorldSave,
  options: RelationGraphOptions,
): RelationGraphResult {
  const mode = options.mode;
  const focusId =
    options.focusId && save.characters[options.focusId]
      ? options.focusId
      : save.activeCharacterId;
  const showDeceased = options.showDeceased ?? true;
  const deepOrConflictOnly = options.deepOrConflictOnly ?? false;
  const allowedCategories = new Set<RelationCategory>(
    options.categories && options.categories.length > 0
      ? options.categories
      : ALL_RELATION_CATEGORIES,
  );
  const maxNodes = Math.max(8, Math.min(36, options.maxNodes ?? 24));
  const query = (options.searchQuery ?? '').trim().toLowerCase();

  const protagonistGens = getProtagonistGenerations(save);
  const locNames = new Map(save.map.locations.map((l) => [l.id, l.name]));
  const groupNamesMap = new Map((save.groupCards ?? []).map((g) => [g.id, g.name]));

  const allEdges = extractCanonicalEdges(save, { includeBurialLinks: true });
  const filteredEdges = allEdges.filter((e) => {
    if (!allowedCategories.has(e.category)) return false;
    if (deepOrConflictOnly && !isDeepOrConflictType(e.type)) return false;
    return true;
  });

  const adj = new Map<string, CanonicalRelationEdge[]>();
  for (const e of filteredEdges) {
    if (!adj.has(e.sourceId)) adj.set(e.sourceId, []);
    if (!adj.has(e.targetId)) adj.set(e.targetId, []);
    adj.get(e.sourceId)!.push(e);
    adj.get(e.targetId)!.push(e);
  }

  const charPriority = (id: string, edgeToFocus?: CanonicalRelationEdge): number => {
    const ch = save.characters[id];
    if (!ch) return -999;
    let score = 0;
    if (id === save.activeCharacterId) score += 1000;
    if (id === focusId) score += 900;
    if (protagonistGens.has(id)) score += 260;
    if (ch.isKeyNpc) score += 130;
    if (ch.status === 'alive') score += 25;
    if (edgeToFocus) {
      if (edgeToFocus.category === 'kin') score += 110;
      else if (edgeToFocus.category === 'bond') score += 95;
      else if (edgeToFocus.category === 'conflict') score += 75;
      score += Math.abs(edgeToFocus.affinity);
    }
    return score;
  };

  const allowNode = (id: string, mustKeep = false): boolean => {
    const ch = save.characters[id];
    if (!ch) return false;
    if (mustKeep) return true;
    if (!showDeceased && ch.status === 'dead') return false;
    return true;
  };

  const nodes: GraphNode[] = [];
  const selectedIds = new Set<string>();
  let totalAvailableNodes = 0;
  let generationColumns: RelationGraphResult['generationColumns'];
  const extraSyntheticEdges: CanonicalRelationEdge[] = [];

  if (mode === 'ego') {
    const focusChar = save.characters[focusId];
    if (focusChar) {
      selectedIds.add(focusId);
      nodes.push(
        makeGraphNode(
          save,
          focusChar,
          protagonistGens,
          locNames,
          groupNamesMap,
          focusId,
          0,
          [],
          CENTER_X,
          CENTER_Y,
        ),
      );

      // 1-hop neighbors
      const hop1Map = new Map<string, CanonicalRelationEdge>();
      for (const e of adj.get(focusId) ?? []) {
        const other = e.sourceId === focusId ? e.targetId : e.sourceId;
        if (!allowNode(other)) continue;
        if (!hop1Map.has(other)) hop1Map.set(other, e);
      }

      const hop1Sorted = Array.from(hop1Map.entries()).sort(
        (a, b) => charPriority(b[0], b[1]) - charPriority(a[0], a[1]),
      );
      const maxRing1 = Math.min(12, Math.max(6, Math.floor((maxNodes - 1) * 0.55)));
      const ring1Entries = hop1Sorted.slice(0, maxRing1);

      // Sort ring 1 by category so kin/bonds/friendly/conflict form tidy sectors
      const catOrder: Record<RelationCategory, number> = {
        kin: 0,
        bond: 1,
        friendly: 2,
        conflict: 3,
      };
      ring1Entries.sort(
        (a, b) =>
          catOrder[a[1].category] - catOrder[b[1].category] ||
          charPriority(b[0], b[1]) - charPriority(a[0], a[1]),
      );

      const r1 = 112;
      const ring1Angles = new Map<string, number>();
      ring1Entries.forEach(([id], idx) => {
        const angle = -Math.PI / 2 + (Math.PI * 2 * idx) / Math.max(1, ring1Entries.length);
        ring1Angles.set(id, angle);
        selectedIds.add(id);
        nodes.push(
          makeGraphNode(
            save,
            save.characters[id],
            protagonistGens,
            locNames,
            groupNamesMap,
            focusId,
            1,
            [focusId],
            CENTER_X + Math.cos(angle) * r1,
            CENTER_Y + Math.sin(angle) * r1,
          ),
        );
      });

      // 2-hop neighbors reached through ring-1 nodes (never misclassify truncated 1-hop neighbors)
      const hop2Bridges = new Map<string, { bridges: string[]; bestEdge: CanonicalRelationEdge }>();
      for (const [bridgeId] of ring1Entries) {
        for (const e of adj.get(bridgeId) ?? []) {
          const other = e.sourceId === bridgeId ? e.targetId : e.sourceId;
          if (selectedIds.has(other) || hop1Map.has(other) || !allowNode(other)) continue;
          const prev = hop2Bridges.get(other);
          if (!prev) {
            hop2Bridges.set(other, { bridges: [bridgeId], bestEdge: e });
          } else {
            if (!prev.bridges.includes(bridgeId)) {
              prev.bridges.push(bridgeId);
            }
            if (charPriority(other, e) > charPriority(other, prev.bestEdge)) {
              prev.bestEdge = e;
            }
          }
        }
      }

      totalAvailableNodes = 1 + hop1Map.size + hop2Bridges.size;
      const remainingBudget = Math.max(0, maxNodes - nodes.length);
      const hop2Picked = Array.from(hop2Bridges.entries())
        .sort(
          (a, b) =>
            charPriority(b[0], b[1].bestEdge) - charPriority(a[0], a[1].bestEdge),
        )
        .slice(0, remainingBudget);

      const desiredOuter = hop2Picked.map(([id, info], idx) => {
        const primaryBridge = info.bridges[0];
        const baseAngle = ring1Angles.get(primaryBridge) ?? -Math.PI / 2;
        const smallOffset = ((idx % 3) - 1) * 0.14;
        return { id, angle: baseAngle + smallOffset };
      });
      const spacedOuter = spreadAnglesWithMinGap(desiredOuter, 0.36);
      const r2 = 194;

      for (const [id, info] of hop2Picked) {
        const angle = spacedOuter.get(id) ?? 0;
        selectedIds.add(id);
        nodes.push(
          makeGraphNode(
            save,
            save.characters[id],
            protagonistGens,
            locNames,
            groupNamesMap,
            focusId,
            2,
            info.bridges,
            CENTER_X + Math.cos(angle) * r2,
            CENTER_Y + Math.sin(angle) * r2,
          ),
        );
      }
    }
  } else if (mode === 'lineage') {
    // Multi-generation protagonist timeline + their deepest kin/bond/burial attachments
    const prots = Array.from(protagonistGens.entries())
      .filter(([id]) => Boolean(save.characters[id]))
      .sort((a, b) => a[1] - b[1]);

    // Show up to latest 6 generations horizontally for crisp legibility
    const visibleProts = prots.slice(-6);
    const colCount = Math.max(1, visibleProts.length);
    const leftPad = colCount === 1 ? CENTER_X : 92;
    const rightPad = colCount === 1 ? CENTER_X : GRAPH_WIDTH - 92;
    const stepX = colCount > 1 ? (rightPad - leftPad) / (colCount - 1) : 0;

    generationColumns = visibleProts.map(([, gen], idx) => ({
      generation: gen,
      x: Math.round(leftPad + idx * stepX),
      label: `第 ${gen} 世`,
    }));

    const protY = 170;
    const protCoords = new Map<string, { x: number; y: number }>();

    visibleProts.forEach(([pid], idx) => {
      const x = leftPad + idx * stepX;
      protCoords.set(pid, { x, y: protY });
      selectedIds.add(pid);
      nodes.push(
        makeGraphNode(
          save,
          save.characters[pid],
          protagonistGens,
          locNames,
          groupNamesMap,
          focusId,
          pid === focusId ? 0 : 1,
          [],
          x,
          protY,
        ),
      );
      if (idx > 0) {
        const prevPid = visibleProts[idx - 1][0];
        const alreadyLinked = filteredEdges.some(
          (e) =>
            (e.sourceId === prevPid && e.targetId === pid) ||
            (e.targetId === prevPid && e.sourceId === pid),
        );
        if (!alreadyLinked && allowedCategories.has('bond')) {
          extraSyntheticEdges.push({
            id: `edge_gen_${prevPid}_${pid}`,
            sourceId: prevPid,
            targetId: pid,
            type: 'generation',
            category: 'bond',
            label: '世代延续',
            directed: true,
            affinity: 0,
            syntheticKind: 'generation',
          });
        }
      }
    });

    // Attach top kin / spouse / sworn / mentor / apprentice / burier around each generation column
    const perProtCap = Math.max(2, Math.min(8, Math.floor((maxNodes - visibleProts.length) / colCount)));
    const attachedPool = new Set<string>();
    visibleProts.forEach(([pid]) => {
      const base = protCoords.get(pid)!;
      const related = (adj.get(pid) ?? [])
        .map((e) => ({
          id: e.sourceId === pid ? e.targetId : e.sourceId,
          edge: e,
        }))
        .filter((x) => !selectedIds.has(x.id) && allowNode(x.id))
        .sort((a, b) => charPriority(b.id, b.edge) - charPriority(a.id, a.edge));

      for (const r of related) attachedPool.add(r.id);

      const picked = related.slice(0, perProtCap);
      const seniors = picked.filter(
        ({ id, edge }) => (edge.type === 'parent' || edge.type === 'mentor') && edge.sourceId === id,
      );
      const others = picked.filter(
        ({ id, edge }) => !((edge.type === 'parent' || edge.type === 'mentor') && edge.sourceId === id),
      );

      const colHalfSpan = colCount === 1 ? 210 : colCount === 2 ? 120 : colCount <= 4 ? 72 : 48;

      // Seniors neatly spread across top band without stacking
      seniors.forEach(({ id }, sIdx) => {
        const row = Math.floor(sIdx / 3);
        const rowCount = Math.min(3, seniors.length - row * 3);
        const colInRow = sIdx % 3;
        const step = rowCount <= 1 ? 0 : Math.min(96, (colHalfSpan * 2) / Math.max(1, rowCount - 1));
        const x = base.x + (colInRow - (rowCount - 1) / 2) * step;
        const y = row === 0 ? 64 : 108;
        selectedIds.add(id);
        nodes.push(
          makeGraphNode(
            save,
            save.characters[id],
            protagonistGens,
            locNames,
            groupNamesMap,
            focusId,
            2,
            [pid],
            Math.max(46, Math.min(GRAPH_WIDTH - 46, x)),
            Math.max(44, Math.min(GRAPH_HEIGHT - 44, y)),
          ),
        );
      });

      // Peers / spouses / descendants laid out in a clean multi-column grid below the spine
      const maxCols = colCount === 1 ? 4 : colCount === 2 ? 3 : 2;
      others.forEach(({ id }, oIdx) => {
        const row = Math.floor(oIdx / maxCols);
        const rowCount = Math.min(maxCols, others.length - row * maxCols);
        const colInRow = oIdx % maxCols;
        const step = rowCount <= 1 ? 0 : Math.min(110, (colHalfSpan * 2) / Math.max(1, rowCount - 1));
        const x = base.x + (colInRow - (rowCount - 1) / 2) * step;
        const y = 278 + row * 68;
        selectedIds.add(id);
        nodes.push(
          makeGraphNode(
            save,
            save.characters[id],
            protagonistGens,
            locNames,
            groupNamesMap,
            focusId,
            2,
            [pid],
            Math.max(46, Math.min(GRAPH_WIDTH - 46, x)),
            Math.max(44, Math.min(GRAPH_HEIGHT - 42, y)),
          ),
        );
      });
    });

    totalAvailableNodes = visibleProts.length + attachedPool.size;
  } else {
    // 'local' mode: settlement or GroupCard network
    const targetLocId =
      options.locationId ?? save.characters[focusId]?.locationId ?? save.map.locations[0]?.id;
    const targetGroupId = options.groupId || undefined;

    const pool = Object.values(save.characters).filter((ch) => {
      if (!showDeceased && ch.status === 'dead') return false;
      if (targetGroupId) {
        return (ch.groupIds ?? []).includes(targetGroupId);
      }
      return ch.locationId === targetLocId;
    });

    totalAvailableNodes = pool.length;
    const degree = (id: string) => (adj.get(id) ?? []).length;
    const sortedPool = [...pool].sort((a, b) => {
      const diff = charPriority(b.id) + degree(b.id) * 14 - (charPriority(a.id) + degree(a.id) * 14);
      if (diff !== 0) return diff;
      return a.id.localeCompare(b.id);
    });
    const picked = sortedPool.slice(0, maxNodes);

    // Group by primary groupId so faction peers sit adjacent
    const primaryGroupKey = (ch: Character) => ch.groupIds?.[0] ?? 'zzz_none';

    const innerCount = Math.min(picked.length, picked.length <= 8 ? picked.length : 8);
    const inner = picked.slice(0, innerCount);
    const outer = picked.slice(innerCount).sort((a, b) =>
      primaryGroupKey(a).localeCompare(primaryGroupKey(b)),
    );

    const rInner = inner.length === 1 ? 0 : inner.length <= 4 ? 76 : 96;
    inner.forEach((ch, idx) => {
      const angle = -Math.PI / 2 + (Math.PI * 2 * idx) / Math.max(1, inner.length);
      selectedIds.add(ch.id);
      nodes.push(
        makeGraphNode(
          save,
          ch,
          protagonistGens,
          locNames,
          groupNamesMap,
          focusId,
          ch.id === focusId ? 0 : 1,
          [],
          CENTER_X + Math.cos(angle) * rInner,
          CENTER_Y + Math.sin(angle) * rInner,
        ),
      );
    });

    const rOuter = 188;
    outer.forEach((ch, idx) => {
      const angle = -Math.PI / 2 + (Math.PI * 2 * idx) / Math.max(1, outer.length);
      selectedIds.add(ch.id);
      nodes.push(
        makeGraphNode(
          save,
          ch,
          protagonistGens,
          locNames,
          groupNamesMap,
          focusId,
          2,
          [],
          CENTER_X + Math.cos(angle) * rOuter,
          CENTER_Y + Math.sin(angle) * rOuter,
        ),
      );
    });
  }

  // Final edges connecting selected nodes
  const finalEdges: GraphEdge[] = [...filteredEdges, ...extraSyntheticEdges]
    .filter((e) => selectedIds.has(e.sourceId) && selectedIds.has(e.targetId))
    .map((e) => ({
      ...e,
      isDirectToFocus: e.sourceId === focusId || e.targetId === focusId,
    }));

  const matchedSearchIds = query
    ? nodes
        .filter(
          (n) =>
            n.name.toLowerCase().includes(query) ||
            n.occupation.toLowerCase().includes(query) ||
            n.groupNames.some((g) => g.toLowerCase().includes(query)),
        )
        .map((n) => n.id)
    : [];

  return {
    mode,
    focusId,
    width: GRAPH_WIDTH,
    height: GRAPH_HEIGHT,
    nodes,
    edges: finalEdges,
    matchedSearchIds,
    totalAvailableNodes,
    truncatedCount: Math.max(0, totalAvailableNodes - nodes.length),
    generationColumns,
  };
}
