import { SliderControlBlock } from '../controls/SliderControlBlock';
import { Pad2DControlBlock } from '../controls/Pad2DControlBlock';
import { ImageButtonBlock } from '../controls/ImageButtonBlock';
import type { ContentLeafBlock } from '../../../core/types';
import { parseVarBoolean, type BlockRenderer } from './shared';

export const CONTROL_BLOCK_RENDERERS: {
  [K in 'slider' | 'pad2d' | 'image_button']: BlockRenderer<Extract<ContentLeafBlock, { type: K }>>;
} = {
  slider: (block, { entity, idx, inRow, onSliderChange, onSliderCommit, onScriptInputChange }) => {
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
        onChange={(nextVal) => {
          if (onSliderChange) onSliderChange(entity.id, bindKey, nextVal);
          else onScriptInputChange(entity.id, bindKey, String(nextVal));
        }}
        onCommit={(nextVal) => {
          onSliderCommit?.(entity.id, bindKey, nextVal);
        }}
      />
    );
  },

  pad2d: (block, { entity, idx, onPad2DChange, onPad2DCommit, onScriptInputChange, onBatchUpdateVars, onRunScriptClick }) => {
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
        onChange={(nextX, nextY) => {
          if (onPad2DChange) onPad2DChange(entity.id, bindX, nextX, bindY, nextY);
          else {
            onScriptInputChange(entity.id, bindX, String(nextX));
            onScriptInputChange(entity.id, bindY, String(nextY));
          }
        }}
        onCommit={(nextX, nextY) => {
          onPad2DCommit?.(entity.id, bindX, nextX, bindY, nextY);
        }}
      />
    );
  },

  image_button: (block, { entity, idx, inRow, onImageButtonTrigger, onRunScriptClick, onScriptInputChange }) => {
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
        onTrigger={(nextIsOn) => {
          if (onImageButtonTrigger) {
            onImageButtonTrigger(entity.id, block.id, bindKey, nextIsOn, isToggle);
          } else {
            onRunScriptClick(entity.id, block.id);
          }
        }}
        onUpdateStateImage={(st, nextUrl) => {
          const targetKey =
            st === 'off' ? offKey : st === 'on' ? onKey : st === 'hover' ? hoverKey : clickKey;
          onScriptInputChange(entity.id, targetKey, nextUrl);
        }}
      />
    );
  },
};
