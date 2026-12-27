import { loadAncientEraPack } from '@/data/ancient';
import { loadFolkloreEraPack } from '@/data/folklore';
import { loadRepublicEraPack } from '@/data/republic';
import type { EraPack } from '@/types/era';

export interface BuiltinEraMeta {
  id: string;
  name: string;
  tagline: string;
  defaultSupernatural: 'none' | 'low';
  loader: () => EraPack;
}

export const BUILTIN_ERA_LIST: readonly BuiltinEraMeta[] = [
  {
    id: 'ancient',
    name: '中国古代·写实世俗',
    tagline: '官府、宗族、行帮与江湖侠气并存，纯写实古代长卷',
    defaultSupernatural: 'none',
    loader: loadAncientEraPack,
  },
  {
    id: 'folklore_low_magic',
    name: '幽冥志怪·低魔古卷',
    tagline: '阴山古驿、荒祠秘闻与民间方术，低魔写实志怪风',
    defaultSupernatural: 'low',
    loader: loadFolkloreEraPack,
  },
  {
    id: 'republic_mystery',
    name: '旧城风云·民国奇案',
    tagline: '洋行、报馆、巡捕与码帮交织的民国商埠探案风云',
    defaultSupernatural: 'none',
    loader: loadRepublicEraPack,
  },
];

export function findBuiltinEraPackById(eraId: string): EraPack | null {
  const meta = BUILTIN_ERA_LIST.find((e) => e.id === eraId);
  return meta ? meta.loader() : null;
}

export function loadBuiltinEraPackById(eraId: string): EraPack {
  return findBuiltinEraPackById(eraId) ?? loadAncientEraPack();
}

export function getEraPackDefaultSupernatural(eraId: string): 'none' | 'low' {
  return BUILTIN_ERA_LIST.find((e) => e.id === eraId)?.defaultSupernatural ?? 'none';
}
