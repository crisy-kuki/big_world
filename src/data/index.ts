/**
 * Stream 1 — Era Data Packs & Schema (`src/data`).
 * Static era definitions, Zod validation schema, and built-in era registry.
 */
export * from './eraPackSchema';
export * from './eraRegistry';
export { loadAncientEraPack } from './ancient';
export { loadFolkloreEraPack } from './folklore';
export { loadRepublicEraPack } from './republic';
