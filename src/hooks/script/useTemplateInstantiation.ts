/**
 * @file useTemplateInstantiation.ts
 * @description 将模板实例化为画布节点或背景批注并做非重叠避让定位，从 `src/App.tsx` 抽离。
 */
import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import { findNonOverlappingPosition, type RectBox } from '../../core/graph/placement';
import type { BaseBlueprint, BlueprintTemplate, CanvasAnnotation, EffectiveBlueprintNode, BlueprintNode } from '../../core/types';

export interface TemplateInstantiationParams {
  SELF_CID: string;
  baseRef: MutableRefObject<BaseBlueprint>;
  effectiveNodesRef: MutableRefObject<Record<string, EffectiveBlueprintNode>>;
  effectiveAnnotationsRef: MutableRefObject<Record<string, CanvasAnnotation>>;
  pushHistory: () => void;
  setBase: Dispatch<SetStateAction<BaseBlueprint>>;
  setInspectingNodeId: Dispatch<SetStateAction<string | null>>;
  setChunkSyncTick: Dispatch<SetStateAction<number>>;
  setStatusLog: Dispatch<SetStateAction<string>>;
}

export function useTemplateInstantiation(params: TemplateInstantiationParams) {
  const {
    SELF_CID,
    baseRef,
    effectiveNodesRef,
    effectiveAnnotationsRef,
    pushHistory,
    setBase,
    setInspectingNodeId,
    setChunkSyncTick,
    setStatusLog,
  } = params;

  const instantiateTemplateAt = useCallback((tpl: BlueprintTemplate, worldX: number, worldY: number) => {
    pushHistory();
    const x = Math.round(worldX);
    const y = Math.round(worldY);
    if (tpl.kind === 'annotation' && tpl.annotationPreset) {
      const id = `ann-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
      setBase((prev) => ({
        ...prev,
        version: prev.version + 1,
        annotations: {
          ...prev.annotations,
          [id]: {
            ...tpl.annotationPreset!,
            id,
            x,
            y,
            rev: 1,
            cid: SELF_CID,
          },
        },
      }));
      setStatusLog(`已在 (${x}, ${y}) 放入「${tpl.name}」`);
      return;
    }

    if (tpl.kind === 'node' && tpl.nodePreset) {
      const id = `node-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
      const existingBoxes: RectBox[] = Object.values(effectiveNodesRef.current).map((n) => ({
        x: n.x,
        y: n.y,
        width: n.width,
        height: n.height,
      }));
      const placed = findNonOverlappingPosition(
        { x, y, width: tpl.nodePreset.width, height: tpl.nodePreset.height },
        existingBoxes,
        { gap: 20 }
      );
      const newNode: BlueprintNode = {
        ...tpl.nodePreset,
        id,
        x: placed.x,
        y: placed.y,
        defaultVars: { ...tpl.nodePreset.defaultVars },
        buttons: tpl.nodePreset.buttons ? tpl.nodePreset.buttons.map((b) => ({ ...b })) : [],
        rev: 1,
        cid: SELF_CID,
      };
      setBase((prev) => ({
        ...prev,
        version: prev.version + 1,
        nodes: { ...prev.nodes, [id]: newNode },
      }));
      setStatusLog(`已放入「${tpl.name}」，可直接拖动或改字`);
    }
  }, [pushHistory]);

  return instantiateTemplateAt;
}
