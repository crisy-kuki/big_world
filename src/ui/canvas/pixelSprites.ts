import type { BuildingKind, LocationKind, Season, TerrainKind } from '@/types/world';

export interface SeasonalPalette {
  worldPaper: string;
  worldGrid: string;
  ground: string;
  groundAlt: string;
  groundSpec: string;
  wildGround: string;
  wildAlt: string;
  foliageDark: string;
  foliageMain: string;
  foliageLight: string;
  waterDeep: string;
  waterMain: string;
  waterLight: string;
  hillDark: string;
  hillMain: string;
  hillLight: string;
  roofCap: string;
}

export const SEASON_PALETTES: Record<Season, SeasonalPalette> = {
  spring: {
    worldPaper: '#ece5d3',
    worldGrid: 'rgba(116, 108, 78, 0.14)',
    ground: '#e6ddc7',
    groundAlt: '#ddd2ba',
    groundSpec: '#c7b89c',
    wildGround: '#d4e2c3',
    wildAlt: '#c6d8b3',
    foliageDark: '#3c6b3a',
    foliageMain: '#5a8f4e',
    foliageLight: '#89ba73',
    waterDeep: '#3d6e85',
    waterMain: '#5c93aa',
    waterLight: '#9bc6d6',
    hillDark: '#6e6552',
    hillMain: '#8c836c',
    hillLight: '#b3aa90',
    roofCap: '#596370',
  },
  summer: {
    worldPaper: '#eae0c8',
    worldGrid: 'rgba(122, 104, 72, 0.15)',
    ground: '#e5d8bc',
    groundAlt: '#d8c9a9',
    groundSpec: '#bfa986',
    wildGround: '#c4d8ae',
    wildAlt: '#b4cc9b',
    foliageDark: '#26532e',
    foliageMain: '#3e7a41',
    foliageLight: '#6ca35d',
    waterDeep: '#2e5d7a',
    waterMain: '#4782a1',
    waterLight: '#82bad4',
    hillDark: '#625846',
    hillMain: '#80745d',
    hillLight: '#a69a7f',
    roofCap: '#4c5663',
  },
  autumn: {
    worldPaper: '#ede1c9',
    worldGrid: 'rgba(136, 100, 68, 0.16)',
    ground: '#e6d6b8',
    groundAlt: '#d8c3a0',
    groundSpec: '#ba9f78',
    wildGround: '#ded2b0',
    wildAlt: '#d3c299',
    foliageDark: '#8b4324',
    foliageMain: '#bd6831',
    foliageLight: '#dfa04a',
    waterDeep: '#456474',
    waterMain: '#638394',
    waterLight: '#99b4c2',
    hillDark: '#6f5946',
    hillMain: '#8e755c',
    hillLight: '#b59d82',
    roofCap: '#5c5957',
  },
  winter: {
    worldPaper: '#e7e7e2',
    worldGrid: 'rgba(104, 114, 124, 0.15)',
    ground: '#e2e2dd',
    groundAlt: '#d4d6d1',
    groundSpec: '#b6bbb7',
    wildGround: '#dde4e3',
    wildAlt: '#cfd9da',
    foliageDark: '#475c5b',
    foliageMain: '#647d7a',
    foliageLight: '#e9eff0',
    waterDeep: '#506f82',
    waterMain: '#7798ab',
    waterLight: '#c8dde6',
    hillDark: '#666e75',
    hillMain: '#8a949c',
    hillLight: '#e8eef0',
    roofCap: '#dfe6ea',
  },
};

export function getSeasonalPalette(season: Season): SeasonalPalette {
  return SEASON_PALETTES[season] ?? SEASON_PALETTES.spring;
}

export type PixelSpriteKey =
  | 'tile_earth'
  | 'tile_wild'
  | 'tile_tree'
  | 'tile_river'
  | 'tile_hill'
  | 'map_city'
  | 'map_town'
  | 'map_village'
  | 'map_wilderness'
  | 'map_fog'
  | 'bld_yamen'
  | 'bld_market'
  | 'bld_inn'
  | 'bld_clinic'
  | 'bld_notice'
  | 'bld_home'
  | 'bld_shrine'
  | 'bld_camp'
  | 'trace_grave'
  | 'trace_corpse'
  | 'trace_relic'
  | 'npc_common'
  | 'npc_key'
  | 'npc_kin';

// Every matrix is strictly 16 rows x 16 cols. '.' means transparent.
const SPRITE_MATRICES: Record<PixelSpriteKey, readonly string[]> = {
  tile_earth: [
    'gggggggggggggggg',
    'gggaaggggggggggg',
    'gggggggggggSgggg',
    'gggggggggggggggg',
    'gggggggaaggggggg',
    'gggggggggggggggg',
    'ggSggggggggggagg',
    'gggggggggggggggg',
    'gggggggggggaaggg',
    'gggaaggggggggggg',
    'gggggggggggggggg',
    'ggggggggSggggggg',
    'gggggggggggggggg',
    'ggagggggggggaggg',
    'gggggggggggggggg',
    'gggggSgggggggggg',
  ],
  tile_wild: [
    'wwwwwwwwwwwwwwww',
    'wwvwwwwwfwwwwwww',
    'wwwwwwwwwwwwwwww',
    'wwwwwwwwwwwvwwww',
    'wwwfwwwwwwwwwwww',
    'wwwwwwwwwwwwwwww',
    'wwwwwwvwwwwwwfww',
    'wwwwwwwwwwwwwwww',
    'wwwwwfwwwwwwwwww',
    'wwwwwwwwwwvwwwww',
    'wvwwwwwwwwwwwwww',
    'wwwwwwwwwwwwwwww',
    'wwwwwwwwfwwwwwww',
    'wwwvwwwwwwwwwvww',
    'wwwwwwwwwwwwwwww',
    'wwwwwwfwwwwwwwww',
  ],
  tile_tree: [
    '......dddd......',
    '.....dFLLFd.....',
    '....dFLLLLFd....',
    '...dFFLLFFFdd...',
    '..dFFFLLFFFFdd..',
    '...dFFLLFFFdd...',
    '..dFFLLLLFFFdd..',
    '.dFFFFLLFFFFFdd.',
    '.dFFFFFFFFFFddd.',
    '..ddFFFFFFFddd..',
    '....dddFFFdd....',
    '......bWWb......',
    '......bWWb......',
    '......bWWb......',
    '.....sbWWbs.....',
    '................',
  ],
  tile_river: [
    'BBBBBBBBBBBBBBBB',
    'BBllllBBBBBBBBBB',
    'BBBBBBBBBBllBBBB',
    'BBBBBBBBBBBBBBBB',
    'DDDDDDBBBBBBBBBB',
    'BBBBBBBBBBBBllBB',
    'BBBBllBBBBBBBBBB',
    'BBBBBBBBDDDDDDBB',
    'BBBBBBBBBBBBBBBB',
    'BBllBBBBBBllBBBB',
    'BBBBBBBBBBBBBBBB',
    'BBBBDDDDDDBBBBBB',
    'BBBBBBBBBBBBllBB',
    'BllBBBBBBBBBBBBB',
    'BBBBBBBBBBBBBBBB',
    'BBBBBBDDDDDDBBBB',
  ],
  tile_hill: [
    '................',
    '................',
    '.......HH.......',
    '......HllH......',
    '.....HllllH.....',
    '....HhhllhhH....',
    '...HhhhllhhhH...',
    '..HhhhhMMhhhhH..',
    '.HhhhhMMMMhhhhH.',
    '.HhhhMMMMMMhhhH.',
    'HhhhhMMMMMMhhhhH',
    'HhhhMMMMMMMMhhhH',
    'HhhMMMMMMMMMMhhH',
    'HHHHHHHHHHHHHHHH',
    '................',
    '................',
  ],
  map_city: [
    '....cc....cc....',
    '...cRRc..cRRc...',
    '..cRRRRccRRRRc..',
    '.cRRRRRRRRRRRRc.',
    '..kppppppppppk..',
    '..kpkkpkpkppkk..',
    '..kppppppppppk..',
    '.kksskksskksskk.',
    '.kssssssssssssk.',
    '.kssskkkkkksssk.',
    '.kssskrrrrksssk.',
    '.kssskrrrrksssk.',
    '.kssskrrrrksssk.',
    '.kssskrrrrksssk.',
    'kkkkkkkkkkkkkkkk',
    '................',
  ],
  map_town: [
    '................',
    '......cccc......',
    '....ccRRRRcc....',
    '..ccRRRRRRRRcc..',
    '.cRRRRRRRRRRRRc.',
    '..kppppppppppk..',
    '..kppkkppkkppk..',
    '..kppyyppyyppk..',
    '..kppppppppppk..',
    '..kppprrrrpppk..',
    '..kppprrrrpppk..',
    '..kppprrrrpppk..',
    '..kppppppppppk..',
    '.kkkkkkkkkkkkkk.',
    '................',
    '................',
  ],
  map_village: [
    '................',
    '..........dd....',
    '....cccc.dFLd...',
    '...cRRRRcdFFd...',
    '..cRRRRRRcddd...',
    '.cRRRRRRRRcWb...',
    '..kppppppk.Wb...',
    '..kppkkppk.Wb...',
    '..kppyyppk.Wb...',
    '..kppppppk......',
    '..kppbbppk......',
    '..kppbbppk......',
    '..kppbbppk......',
    '.kkkkkkkkkk.....',
    '................',
    '................',
  ],
  map_wilderness: [
    '................',
    '.....dd...HH....',
    '....dFLd.HllH...',
    '...dFLLFdhhhH...',
    '..dFFFFFdhhhhH..',
    '...dFFFddhhhhH..',
    '..dFFFFFdMMMMH..',
    '.dFFFFFFdMMMMMH.',
    '..dddFFddMMMMMH.',
    '....bWWb.HHHHHH.',
    '....bWWb........',
    '....bWWb........',
    '...sbWWbs.......',
    '................',
    '................',
    '................',
  ],
  map_fog: [
    '................',
    '................',
    '.....kkkkkk.....',
    '...kkllllllkk...',
    '..kllssssssllk..',
    '.klsskkkkkksslk.',
    '.klsklssssklslk.',
    '.klsksssssklslk.',
    '..klsssssklslk..',
    '...klsssklslk...',
    '....klssklk.....',
    '.....klslk......',
    '.....klslk......',
    '.....kkkkk......',
    '................',
    '................',
  ],
  bld_yamen: [
    '.....cccccc.....',
    '...ccRRRRRRcc...',
    '.ccRRRRRRRRRRcc.',
    'cRRRRRRyyRRRRRRc',
    '.kppppppppppppk.',
    '.kprrppyyppprrk.',
    '.kprrppppppprrk.',
    '.kppppppppppppk.',
    '.kpppkkkkkkpppk.',
    '.kpppkrrrrkpppk.',
    '.kpppkryyrkpppk.',
    '.kpppkrrrrkpppk.',
    '.kpppkrrrrkpppk.',
    '.kkkkkkkkkkkkkk.',
    '................',
    '................',
  ],
  bld_market: [
    '................',
    '.cccccccccccccc.',
    'crryyrryyrryyrrc',
    'crryyrryyrryyrrc',
    'ckkkkkkkkkkkkkkc',
    '.kb..........bk.',
    '.kb..yy..gg..bk.',
    '.kb.yyyygggg.bk.',
    '.kb.bbbbbbbb.bk.',
    '.kb.bWWWWWWb.bk.',
    '.kb.bWWWWWWb.bk.',
    '.kb.bbbbbbbb.bk.',
    '.kb..........bk.',
    '.kkkkkkkkkkkkkk.',
    '................',
    '................',
  ],
  bld_inn: [
    '................',
    '....cccccccc....',
    '..ccRRRRRRRRcc..',
    '.cRRRRRRRRRRRRc.',
    '..kppppppppppk..',
    'yykppkkppkkppk..',
    'yrkppyyppyyppk..',
    'yykppppppppppk..',
    '.bkppprrrrpppk..',
    '.bkppprrrrpppk..',
    '.bkppprrrrpppk..',
    '.bkppprrrrpppk..',
    '..kppppppppppk..',
    '.kkkkkkkkkkkkkk.',
    '................',
    '................',
  ],
  bld_clinic: [
    '................',
    '....cccccccc....',
    '..ccFFFFFFFFcc..',
    '.cFFFFFFFFFFFFc.',
    '..kppppppppppk..',
    '..kppppFFppppk..',
    '..kpppFFFFpppk..',
    '..kppppFFppppk..',
    '..kppppppppppk..',
    '..kppbbppbbppk..',
    '..kppbbppbbppk..',
    '..kppppbbppppk..',
    '..kppppbbppppk..',
    '.kkkkkkkkkkkkkk.',
    '................',
    '................',
  ],
  bld_notice: [
    '................',
    '....cccccccc....',
    '...cbbbbbbbbc...',
    '..kbbbbbbbbbbk..',
    '..kbppppppppbk..',
    '..kbpkkppkkpbk..',
    '..kbppppppppbk..',
    '..kbpkkkkkkpbk..',
    '..kbppppppppbk..',
    '..kbpkkrrkkpbk..',
    '..kbppppppppbk..',
    '..kbbbbbbbbbbk..',
    '....kbb..bbk....',
    '....kbb..bbk....',
    '...kkbb..bbkk...',
    '................',
  ],
  bld_home: [
    '................',
    '......cccc......',
    '....ccRRRRcc....',
    '..ccRRRRRRRRcc..',
    '.cRRRRRRRRRRRRc.',
    '..kppppppppppk..',
    '..kppkkppkkppk..',
    '..kppkkppkkppk..',
    '..kppppppppppk..',
    '..kppppbbppppk..',
    '..kppppbbppppk..',
    '..kppppbbppppk..',
    '..kppppbbppppk..',
    '.kkkkkkkkkkkkkk.',
    '................',
    '................',
  ],
  bld_shrine: [
    '......yyyy......',
    '....ccRRRRcc....',
    '..ccRRRRRRRRcc..',
    '.cRRRRRRRRRRRRc.',
    '...krrrrrrrrk...',
    '...krppyyppkr...',
    '...krppyyppkr...',
    '...krppppppkr...',
    '...krppkkppkr...',
    '...krppkkppkr...',
    '...krppkkppkr...',
    '..kssssssssssk..',
    '.kssssssssssssk.',
    '.kkkkkkkkkkkkkk.',
    '................',
    '................',
  ],
  bld_camp: [
    '................',
    '.......yy.......',
    '.....yyyyyy.....',
    '...yyyyyyyyyy...',
    '..yyyyyyyyyyyy..',
    '.kbbbbbbbbbbbbk.',
    '..kb........bk..',
    '..kb........bk..',
    '..kb...rr...bk..',
    '..kb..ryyr..bk..',
    '..kb..bbbb..bk..',
    '..kb........bk..',
    '..kb........bk..',
    '.kbb........bbk.',
    '................',
    '................',
  ],
  trace_grave: [
    '................',
    '......kkkk......',
    '.....kssssk.....',
    '....ksskkssk....',
    '....kssssssk....',
    '....ksskkssk....',
    '....kssssssk....',
    '....kssssssk....',
    '...kssssssssk...',
    '..khhhhhhhhhhk..',
    '.khhhhhhhhhhhhk.',
    '.khhddhhhhddhhk.',
    'khhhhhhhhhhhhhhk',
    'kkkkkkkkkkkkkkkk',
    '................',
    '................',
  ],
  trace_corpse: [
    '................',
    '................',
    '.....kkkkkk.....',
    '....kppppppk....',
    '...kppkppkppk...',
    '...kppppppppk...',
    '....kppkkppk....',
    '.....kkkkkk.....',
    '..kk..kppk..kk..',
    '.kppkkppppkkppk.',
    '..kk..kppk..kk..',
    '.....kppppk.....',
    '...kkpp..ppkk...',
    '..kppk....kppk..',
    '...kk......kk...',
    '................',
  ],
  trace_relic: [
    '................',
    '................',
    '................',
    '...kkkkkkkkkk...',
    '..kbbbbbbbbbbk..',
    '..kbbyyyyyybbk..',
    '..kbbbyyybbbbk..',
    '..kkkkkkkkkkkk..',
    '..kbbbbbbbbbbk..',
    '..kbbbbyybbbbk..',
    '..kbbbbbbbbbbk..',
    '..kbbbbbbbbbbk..',
    '...kkkkkkkkkk...',
    '................',
    '................',
    '................',
  ],
  npc_common: [
    '......kkkk......',
    '.....kkkkkk.....',
    '.....kppppk.....',
    '.....kpkppk.....',
    '.....kppppk.....',
    '......kkkk......',
    '....kkBBBBkk....',
    '...kBBBBBBBBk...',
    '...kBpBBBBpBk...',
    '...kBBBBBBBBk...',
    '....kBkkkkBk....',
    '....kBBBBBBk....',
    '....kBBkkBBk....',
    '....kbb..bbk....',
    '....kkk..kkk....',
    '................',
  ],
  npc_key: [
    '.....kyyyyk.....',
    '.....kkkkkk.....',
    '.....kppppk.....',
    '.....kpkppk.....',
    '.....kppppk.....',
    '......kkkk......',
    '....kkrrrrkk....',
    '...krrryyrrrk...',
    '...krpryyprrk...',
    '...krrryyrrrk...',
    '....kryyyyrk....',
    '....krrrrrrk....',
    '....krrkkrrk....',
    '....kbb..bbk....',
    '....kkk..kkk....',
    '................',
  ],
  npc_kin: [
    '......kkkk......',
    '.....kkkkkk.....',
    '.....kppppk.....',
    '.....kpkppk.....',
    '.....kppppk.....',
    '......kkkk......',
    '....kkFFFFkk....',
    '...kFFFFFFFFk...',
    '...kFpFFFFpFk...',
    '...kFFFFFFFFk...',
    '....kFyyyyFk....',
    '....kFFFFFFk....',
    '....kFFkkFFk....',
    '....kbb..bbk....',
    '....kkk..kkk....',
    '................',
  ],
};

export const PIXEL_SPRITE_KEYS = Object.keys(SPRITE_MATRICES) as PixelSpriteKey[];

export function getSpritePixelMatrix(key: PixelSpriteKey): readonly string[] {
  return SPRITE_MATRICES[key];
}

function buildCharColorMap(season: Season): Record<string, string> {
  const pal = getSeasonalPalette(season);
  return {
    g: pal.ground,
    a: pal.groundAlt,
    S: pal.groundSpec,
    s: '#8f897e',
    w: pal.wildGround,
    v: pal.wildAlt,
    f: pal.foliageLight,
    d: pal.foliageDark,
    F: pal.foliageMain,
    L: pal.foliageLight,
    B: pal.waterMain,
    D: pal.waterDeep,
    l: pal.waterLight,
    H: pal.hillDark,
    h: pal.hillMain,
    M: pal.hillLight,
    c: pal.roofCap,
    R: '#5a4d46',
    p: '#f1e7d2',
    k: '#2a221b',
    r: '#9e2e27',
    y: '#d4a238',
    b: '#6e4a2e',
    W: '#8f623d',
  };
}

const spriteCache = new Map<string, HTMLCanvasElement>();

/**
 * Returns a cached 16x16 offscreen HTMLCanvasElement for a given sprite and season.
 * Crisp pixel art with zero external asset files.
 */
export function getPixelSpriteCanvas(
  key: PixelSpriteKey,
  season: Season,
): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const cacheKey = `${season}:${key}`;
  const cached = spriteCache.get(cacheKey);
  if (cached) return cached;

  const canvas = document.createElement('canvas');
  canvas.width = 16;
  canvas.height = 16;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const matrix = SPRITE_MATRICES[key];
  const colorMap = buildCharColorMap(season);
  for (let y = 0; y < 16; y++) {
    const row = matrix[y];
    for (let x = 0; x < 16; x++) {
      const ch = row[x];
      if (!ch || ch === '.') continue;
      const color = colorMap[ch];
      if (!color) continue;
      ctx.fillStyle = color;
      ctx.fillRect(x, y, 1, 1);
    }
  }

  spriteCache.set(cacheKey, canvas);
  return canvas;
}

export function buildingKindToSprite(kind: BuildingKind): PixelSpriteKey {
  const map: Record<BuildingKind, PixelSpriteKey> = {
    yamen: 'bld_yamen',
    market: 'bld_market',
    inn: 'bld_inn',
    clinic: 'bld_clinic',
    notice: 'bld_notice',
    home: 'bld_home',
    shrine: 'bld_shrine',
    camp: 'bld_camp',
  };
  return map[kind] ?? 'bld_home';
}

export function locationKindToSprite(kind: LocationKind, discovered: boolean): PixelSpriteKey {
  if (!discovered) return 'map_fog';
  if (kind === 'city') return 'map_city';
  if (kind === 'town') return 'map_town';
  if (kind === 'village') return 'map_village';
  return 'map_wilderness';
}

export function terrainToSprite(terrain: TerrainKind): PixelSpriteKey {
  if (terrain === 'forest') return 'tile_tree';
  if (terrain === 'river') return 'tile_river';
  if (terrain === 'hill' || terrain === 'mountain') return 'tile_hill';
  return 'tile_wild';
}
