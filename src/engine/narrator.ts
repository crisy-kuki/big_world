import type { SceneAction } from '@/types/scene';
import type { ResolvedRoll, WorldSave } from '@/types/world';
import { SEASON_LABELS } from './constants';

export interface SceneBundleContext {
  save: WorldSave;
  locationName: string;
  locationDescription: string;
  presentNpcNames: string[];
  activeQuestHeading?: string;
  activeQuestDescription?: string;
  lastResolvedRoll?: ResolvedRoll;
  actions: SceneAction[];
}

export interface SceneNarrationBundle {
  heading: string;
  narration: string;
  actions: SceneAction[];
}

/**
 * Single-call-per-scene narration seam.
 * Phase 1 uses deterministic TemplateNarrator; Phase 2 plugs in an AI adapter here
 * that polishes narration + options in one batched request with automatic fallback.
 */
export interface NarratorPort {
  renderSceneBundle(ctx: SceneBundleContext): SceneNarrationBundle;
}

export class TemplateNarrator implements NarratorPort {
  renderSceneBundle(ctx: SceneBundleContext): SceneNarrationBundle {
    const { save } = ctx;
    const seasonLabel = SEASON_LABELS[save.season];

    if (save.phase === 'combat' && save.combatState) {
      const c = save.combatState;
      return {
        heading: `交锋 · ${c.enemyName}（第 ${c.round} 合）`,
        narration: `${c.contextLabel}。对手「${c.enemyName}」气力尚余 ${c.enemyHp}/${c.enemyMaxHp}，情势紧迫，择机应对。`,
        actions: ctx.actions,
      };
    }

    if (save.phase === 'aftermath' && save.aftermathState) {
      const af = save.aftermathState;
      if (af.isRetirement) {
        return {
          heading: `前辈交托 · ${af.deceasedName}`,
          narration: af.legacyHook
            ? `${af.deceasedName}在${ctx.locationName}安顿下来，将未结的委托一一摊开。你可以挑自己愿意接手的事，沿着前辈的进度继续办，也可以就此辞行。`
            : `${af.deceasedName}将余下的线索交到你手中。诸事交代妥当，往后再回${ctx.locationName}，仍可登门请教。`,
          actions: ctx.actions,
        };
      }
      return {
        heading: `故人后事 · ${af.deceasedName}`,
        narration: `你立于${ctx.locationName}，眼前正是刚刚逝去的「${af.deceasedName}」。如何处置后事、是否拾取遗物或接下其未竟之托，皆由你一念而决。`,
        actions: ctx.actions,
      };
    }

    if (save.phase === 'passing_years' && save.passingYearsState) {
      return {
        heading: `流年过隙 · ${save.year} 年${seasonLabel}`,
        narration: save.passingYearsState.summaryLines.join('\n'),
        actions: ctx.actions,
      };
    }

    if (ctx.activeQuestHeading && ctx.activeQuestDescription) {
      const troublePrefix = save.activeTroubleCrisis
        ? `【隐患当前 · ${save.activeTroubleCrisis.title}】${save.activeTroubleCrisis.summary}\n`
        : '';
      return {
        heading: ctx.activeQuestHeading,
        narration: `${troublePrefix}${ctx.activeQuestDescription}`,
        actions: ctx.actions,
      };
    }

    if (save.phase === 'adult' && save.activeTroubleCrisis) {
      const cr = save.activeTroubleCrisis;
      return {
        heading: `隐患危机 · ${cr.title}`,
        narration: `身在${ctx.locationName}，你背负的旧患终于发作：${cr.summary} 眼下须择一法应对，或趁机彻底了断，或暂且周旋脱身。`,
        actions: ctx.actions,
      };
    }

    const npcLine =
      ctx.presentNpcNames.length > 0
        ? `近处可见 ${ctx.presentNpcNames.slice(0, 5).join('、')}${ctx.presentNpcNames.length > 5 ? ' 等人' : ''} 往来其间。`
        : '四下颇为清寂，偶有行人匆匆掠过。';

    return {
      heading: `${ctx.locationName} · ${save.year} 年${seasonLabel}`,
      narration: `${ctx.locationDescription}${npcLine}`,
      actions: ctx.actions,
    };
  }
}

export const defaultNarrator: NarratorPort = new TemplateNarrator();
