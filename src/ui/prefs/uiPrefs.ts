import { ref } from 'vue';

export type UiTheme = 'paper' | 'jade_night';
export type UiFontSize = 'small' | 'medium' | 'large';

export interface UiPrefs {
  theme: UiTheme;
  fontSize: UiFontSize;
  lastSlotId: string | null;
  showInnerVoice: boolean;
}

export const ALL_SAVE_SLOTS: readonly string[] = [
  'slot_1',
  'slot_2',
  'slot_3',
  'slot_4',
  'slot_5',
  'slot_6',
];

const UI_PREFS_STORAGE_KEY = 'big_world_text_ui_prefs_v1';

const DEFAULT_UI_PREFS: UiPrefs = {
  theme: 'paper',
  fontSize: 'medium',
  lastSlotId: null,
  showInnerVoice: true,
};

let cachedPrefs: UiPrefs | null = null;

function sanitizeTheme(raw: unknown): UiTheme {
  return raw === 'jade_night' ? 'jade_night' : 'paper';
}

function sanitizeFontSize(raw: unknown): UiFontSize {
  if (raw === 'small' || raw === 'large') return raw;
  return 'medium';
}

function sanitizeSlotId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function loadUiPrefs(): UiPrefs {
  if (cachedPrefs) return { ...cachedPrefs };
  if (typeof window === 'undefined' || typeof window.localStorage === 'undefined') {
    cachedPrefs = { ...DEFAULT_UI_PREFS };
    return { ...cachedPrefs };
  }
  try {
    const raw = window.localStorage.getItem(UI_PREFS_STORAGE_KEY);
    if (!raw) {
      cachedPrefs = { ...DEFAULT_UI_PREFS };
      return { ...cachedPrefs };
    }
    const parsed = JSON.parse(raw) as Partial<UiPrefs>;
    cachedPrefs = {
      theme: sanitizeTheme(parsed.theme),
      fontSize: sanitizeFontSize(parsed.fontSize),
      lastSlotId: sanitizeSlotId(parsed.lastSlotId),
      showInnerVoice: parsed.showInnerVoice !== false,
    };
    return { ...cachedPrefs };
  } catch {
    cachedPrefs = { ...DEFAULT_UI_PREFS };
    return { ...cachedPrefs };
  }
}

export function applyUiPrefsToDocument(prefs: UiPrefs): void {
  if (typeof document === 'undefined' || !document.documentElement) return;
  document.documentElement.dataset.theme = prefs.theme;
  document.documentElement.dataset.fontSize = prefs.fontSize;
}

export const uiTheme = ref<UiTheme>(loadUiPrefs().theme);
export const uiFontSize = ref<UiFontSize>(loadUiPrefs().fontSize);
export const lastPlayedSlotId = ref<string | null>(loadUiPrefs().lastSlotId);
export const showInnerVoice = ref<boolean>(loadUiPrefs().showInnerVoice);

export function saveUiPrefs(patch: Partial<UiPrefs>): UiPrefs {
  const cur = loadUiPrefs();
  const next: UiPrefs = {
    theme: patch.theme !== undefined ? sanitizeTheme(patch.theme) : cur.theme,
    fontSize: patch.fontSize !== undefined ? sanitizeFontSize(patch.fontSize) : cur.fontSize,
    lastSlotId: patch.lastSlotId !== undefined ? sanitizeSlotId(patch.lastSlotId) : cur.lastSlotId,
    showInnerVoice:
      patch.showInnerVoice !== undefined ? Boolean(patch.showInnerVoice) : cur.showInnerVoice,
  };
  cachedPrefs = next;
  uiTheme.value = next.theme;
  uiFontSize.value = next.fontSize;
  lastPlayedSlotId.value = next.lastSlotId;
  showInnerVoice.value = next.showInnerVoice;
  applyUiPrefsToDocument(next);

  if (typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
    try {
      window.localStorage.setItem(UI_PREFS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota/privacy errors
    }
  }
  return { ...next };
}

export function setUiTheme(theme: UiTheme): UiPrefs {
  return saveUiPrefs({ theme });
}

export function setUiFontSize(fontSize: UiFontSize): UiPrefs {
  return saveUiPrefs({ fontSize });
}

export function setLastPlayedSlotId(slotId: string | null): UiPrefs {
  return saveUiPrefs({ lastSlotId: slotId });
}

export function setShowInnerVoice(enabled: boolean): UiPrefs {
  return saveUiPrefs({ showInnerVoice: enabled });
}

export function initUiPrefsOnStartup(): UiPrefs {
  const prefs = loadUiPrefs();
  uiTheme.value = prefs.theme;
  uiFontSize.value = prefs.fontSize;
  lastPlayedSlotId.value = prefs.lastSlotId;
  showInnerVoice.value = prefs.showInnerVoice;
  applyUiPrefsToDocument(prefs);
  return prefs;
}

export function resetUiPrefsCacheForTests(): void {
  cachedPrefs = null;
  uiTheme.value = DEFAULT_UI_PREFS.theme;
  uiFontSize.value = DEFAULT_UI_PREFS.fontSize;
  lastPlayedSlotId.value = DEFAULT_UI_PREFS.lastSlotId;
  showInnerVoice.value = DEFAULT_UI_PREFS.showInnerVoice;
}
