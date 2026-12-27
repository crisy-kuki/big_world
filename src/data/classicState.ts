import { z } from 'zod';
import type { EraPack } from '@/types/era';
import type { WorldSave } from '@/types/world';

// The simulation reader only needs the envelope. The classic engine revalidates
// the embedded save and era before using them. No game engine is loaded here.
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const refs = z.record(z.string().refine(k => !(k in Object.prototype)), z.string().min(1));
export const classicState = z.object({
  version: z.literal(1),
  revision: z.number().int().nonnegative().safe(),
  hour: z.number().int().nonnegative().safe(),
  save: z.custom<WorldSave>(v => object(v) && typeof v.activeCharacterId === 'string' &&
    object(v.characters) && Object.hasOwn(v.characters,v.activeCharacterId) && Array.isArray(v.activeQuests)),
  pack: z.custom<EraPack>(v => object(v) && typeof v.id === 'string' && Array.isArray(v.questArchetypes)),
  people: refs, sites: refs, warning: z.string().optional(),
}).strict().refine(c => c.pack.id === c.save.eraId && c.people[c.save.activeCharacterId] &&
  new Set(Object.values(c.people)).size === Object.keys(c.people).length &&
  new Set(Object.values(c.sites)).size === Object.keys(c.sites).length, '经典分支的时代或人物地点索引不匹配');
export type ClassicState = z.infer<typeof classicState>;
