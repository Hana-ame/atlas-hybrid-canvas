/**
 * @file seedBlueprint.ts
 * @description 种子蓝图与压测蓝图组装入口。
 */
import type { BaseBlueprint, BlueprintNode, CanvasAnnotation } from '../types';
import { createSeedNodes } from './seed/seedNodes';
import { createSeedAnnotations } from './seed/seedAnnotations';
import { createSeedEdges } from './seed/seedEdges';

export function createSeedBlueprint(): BaseBlueprint {
  return {
    version: 1,
    chunkSize: 512,
    nodes: createSeedNodes(),
    annotations: createSeedAnnotations(),
    edges: createSeedEdges(),
  };
}

export function spawnStressChunks(base: BaseBlueprint): BaseBlueprint {
  const palette = ['#2563EB', '#0F766E', '#B45309', '#7C3AED', '#BE123C'];
  const nextNodes = { ...base.nodes };
  const nextAnns = { ...base.annotations };

  for (let cy = -2; cy <= 1; cy++) {
    for (let cx = -2; cx <= 1; cx++) {
      if (cx === 0 && cy === 0) continue;
      const annId = `stress-ann-${cx}-${cy}`;
      nextAnns[annId] = {
        id: annId,
        kind: 'text',
        x: cx * 512 + 16,
        y: cy * 512 + 12,
        width: 460,
        height: 36,
        text: `SECTOR (${cx}, ${cy}) · 压测分区`,
        fontSize: 15,
        color: '#334155',
        bgColor: '#E2E8F0',
        bgOpacity: 0.65,
        weight: 'bold',
        nonInteractive: true,
        rev: 1,
        cid: 'stress',
      };

      for (let i = 0; i < 24; i++) {
        const col = i % 4;
        const row = Math.floor(i / 4);
        const id = `stress-${cx}-${cy}-${i}`;
        nextNodes[id] = {
          id,
          x: cx * 512 + 18 + col * 120,
          y: cy * 512 + 48 + row * 74,
          width: 110,
          height: 62,
          title: `节点 ${cx},${cy}#${i + 1}`,
          body: '',
          category: '压测',
          color: palette[(Math.abs(cx + cy) + i) % palette.length],
          defaultVars: { idx: i + 1, contents: [{ type: 'text', id: `stress-text-${cx}-${cy}-${i}`, text: 'Chunk 压测卡片' }] },
          rev: 1,
          cid: 'stress',
        };
      }
    }
  }

  return {
    ...base,
    version: base.version + 1,
    nodes: nextNodes,
    annotations: nextAnns,
  };
}
