import { CordisContext } from '../core/cordis';
import type { CardRecord } from '../core/types';
import { BUILTIN_BLOCK_PLUGINS } from './builtinBlocks';
import { BUILTIN_CARD_PRESET_PLUGINS } from './builtinCardPresets';

/** 初始化 Cordis 上下文并挂载全部内置积木与卡片预设插件 */
export function createAtlasCordisContext(): CordisContext {
  const ctx = new CordisContext();
  for (const plugin of BUILTIN_BLOCK_PLUGINS) {
    ctx.plugin(plugin);
  }
  for (const plugin of BUILTIN_CARD_PRESET_PLUGINS) {
    ctx.plugin(plugin);
  }
  return ctx;
}

/** 从 Cordis 预设注册表创建默认画布初始卡片 */
export function createInitialCardsFromCordis(ctx: CordisContext): Record<string, CardRecord> {
  const cards: Record<string, CardRecord> = {};
  for (const presetId of ['approval', 'git', 'pi']) {
    const preset = ctx.getCardPreset(presetId);
    if (preset) {
      const card = preset.createCard();
      cards[card.id] = card;
    }
  }
  return cards;
}
