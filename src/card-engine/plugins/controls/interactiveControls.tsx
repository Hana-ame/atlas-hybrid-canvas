import { SliderControlBlock } from '../../blocks/controls/SliderControlBlock';
import { Pad2DControlBlock } from '../../blocks/controls/Pad2DControlBlock';
import { ImageButtonBlock } from '../../blocks/controls/ImageButtonBlock';
import { TimerControlBlock } from '../../blocks/controls/TimerControlBlock';
import type { ContentLeafBlock } from '../../../core/types';
import { parseVarBoolean, resolveNodeActions, type BlockRenderer } from '../../blocks/blockContext';

export const CONTROL_BLOCK_RENDERERS: {
  [K in 'slider' | 'pad2d' | 'image_button' | 'timer']: BlockRenderer<Extract<ContentLeafBlock, { type: K }>>;
} = {
  slider: (block, ctx) => {
    const { entity, idx, inRow } = ctx;
    const actions = resolveNodeActions(ctx);
    const bindKey = block.bind || block.id;
    const rawVal = entity.effectiveVars?.[bindKey];
    const curVal =
      rawVal !== undefined && Number.isFinite(Number(rawVal))
        ? Number(rawVal)
        : Number.isFinite(Number(block.value))
          ? Number(block.value)
          : Number(block.min ?? 0);
    return (
      <SliderControlBlock
        key={`slider-${block.id}-${idx}`}
        label={block.label}
        value={curVal}
        min={block.min}
        max={block.max}
        step={block.step}
        unit={block.unit}
        showValue={block.showValue}
        accentColor={block.accentColor || entity.color}
        width={block.width}
        inRow={inRow}
        onChange={(nextVal) => actions.setVarsLive(entity.id, { [bindKey]: nextVal })}
        onCommit={(nextVal) => actions.commitVars(entity.id, { [bindKey]: nextVal }, { propagation: 'live' })}
      />
    );
  },

  pad2d: (block, ctx) => {
    const { entity, idx } = ctx;
    const actions = resolveNodeActions(ctx);
    const bindX = block.bindX || `${block.id}X`;
    const bindY = block.bindY || `${block.id}Y`;
    const rawX = entity.effectiveVars?.[bindX];
    const rawY = entity.effectiveVars?.[bindY];
    const curX =
      rawX !== undefined && Number.isFinite(Number(rawX))
        ? Number(rawX)
        : Number.isFinite(Number(block.x))
          ? Number(block.x)
          : 0;
    const curY =
      rawY !== undefined && Number.isFinite(Number(rawY))
        ? Number(rawY)
        : Number.isFinite(Number(block.y))
          ? Number(block.y)
          : 0;
    return (
      <Pad2DControlBlock
        key={`pad2d-${block.id}-${idx}`}
        label={block.label}
        labelX={block.labelX}
        labelY={block.labelY}
        x={curX}
        y={curY}
        minX={block.minX}
        maxX={block.maxX}
        stepX={block.stepX}
        minY={block.minY}
        maxY={block.maxY}
        stepY={block.stepY}
        unitX={block.unitX}
        unitY={block.unitY}
        invertY={block.invertY}
        height={block.height}
        accentColor={block.accentColor || '#F59E0B'}
        onChange={(nextX, nextY) => actions.setVarsLive(entity.id, { [bindX]: nextX, [bindY]: nextY })}
        onCommit={(nextX, nextY) => actions.commitVars(entity.id, { [bindX]: nextX, [bindY]: nextY }, { propagation: 'live' })}
      />
    );
  },

  image_button: (block, ctx) => {
    const { entity, idx, inRow } = ctx;
    const actions = resolveNodeActions(ctx);
    const bindKey = block.bind || block.id;
    const isToggle = block.toggle !== false;
    const curOn =
      entity.effectiveVars?.[bindKey] !== undefined
        ? parseVarBoolean(entity.effectiveVars[bindKey])
        : Boolean(block.on);
    const offKey = block.bindOffImage || `${block.id}OffImage`;
    const onKey = block.bindOnImage || `${block.id}OnImage`;
    const hoverKey = block.bindHoverImage || `${block.id}HoverImage`;
    const clickKey = block.bindClickImage || `${block.id}ClickImage`;
    const curOff =
      entity.effectiveVars?.[offKey] !== undefined
        ? String(entity.effectiveVars[offKey])
        : String(block.offImage ?? '');
    const curOnImg =
      entity.effectiveVars?.[onKey] !== undefined
        ? String(entity.effectiveVars[onKey])
        : String(block.onImage ?? '');
    const curHover =
      entity.effectiveVars?.[hoverKey] !== undefined
        ? String(entity.effectiveVars[hoverKey])
        : String(block.hoverImage ?? '');
    const curClick =
      entity.effectiveVars?.[clickKey] !== undefined
        ? String(entity.effectiveVars[clickKey])
        : String(block.clickImage ?? '');
    return (
      <ImageButtonBlock
        key={`imgbtn-${block.id}-${idx}`}
        label={block.label}
        isOn={curOn}
        toggle={isToggle}
        offImage={curOff}
        onImage={curOnImg}
        hoverImage={curHover}
        clickImage={curClick}
        width={block.width}
        height={block.height}
        disabled={Boolean(block.disabled)}
        showStateBadge={block.showStateBadge !== false}
        inRow={inRow}
        onTrigger={(nextIsOn) =>
          actions.commitVars(entity.id, isToggle ? { [bindKey]: nextIsOn } : {}, {
            propagation: isToggle ? 'render' : 'none',
            triggerClickId: block.id,
          })
        }
        onUpdateStateImage={(st, nextUrl) => {
          const targetKey =
            st === 'off' ? offKey : st === 'on' ? onKey : st === 'hover' ? hoverKey : clickKey;
          actions.setVarsLive(entity.id, { [targetKey]: nextUrl });
        }}
      />
    );
  },

  timer: (block, ctx) => {
    const { entity, idx } = ctx;
    const actions = resolveNodeActions(ctx);
    const intervalKey = block.bindInterval || 'intervalSec';
    const enabledKey = block.bindEnabled || 'timerEnabled';
    const tickKey = block.bindTick || 'tick';
    const nowKey = block.bindNow || 'now';
    const rawSec = entity.effectiveVars?.[intervalKey];
    const curSec =
      rawSec !== undefined && Number.isFinite(Number(rawSec))
        ? Number(rawSec)
        : Number(block.intervalSec ?? 15);
    const curEnabled =
      entity.effectiveVars?.[enabledKey] !== undefined
        ? parseVarBoolean(entity.effectiveVars[enabledKey])
        : Boolean(block.enabled);
    const curTick = Number(entity.effectiveVars?.[tickKey] ?? 0) || 0;
    const curNow = String(entity.effectiveVars?.[nowKey] ?? '-');
    return (
      <TimerControlBlock
        key={`timer-${block.id}-${idx}`}
        label={block.label}
        intervalSec={curSec}
        enabled={curEnabled}
        tick={curTick}
        lastNow={curNow}
        accentColor={block.accentColor || entity.color}
        onToggle={(nextEnabled) =>
          actions.commitVars(entity.id, { [enabledKey]: nextEnabled }, { propagation: 'render', skipAutoRun: true })
        }
        onIntervalChange={(nextSec) =>
          actions.commitVars(entity.id, { [intervalKey]: nextSec }, { propagation: 'render', skipAutoRun: true })
        }
        onTick={(nextTick, isoNow) =>
          actions.commitVars(
            entity.id,
            { [tickKey]: nextTick, [nowKey]: isoNow },
            { propagation: 'live', triggerClickId: block.id }
          )
        }
      />
    );
  },
};
