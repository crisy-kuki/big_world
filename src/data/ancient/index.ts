import metaJson from './meta.json';
import questsJson from './quests.json';
import worldEventsJson from './worldEvents.json';
import { validateEraPack } from '@/data/eraPackSchema';
import type { EraPack } from '@/types/era';

let cachedAncientPack: EraPack | null = null;

export function loadAncientEraPack(): EraPack {
  if (!cachedAncientPack) {
    cachedAncientPack = validateEraPack({
      ...metaJson,
      worldEvents: worldEventsJson,
      questArchetypes: questsJson,
    });
  }
  return cachedAncientPack;
}
