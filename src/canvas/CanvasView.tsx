import React, { useMemo } from 'react';
import {
  Background,
  Controls,
  Handle,
  Position,
  ReactFlow,
  type Connection,
  type Edge,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import { CardPreview } from '../components/CardPreview';
import type { AssistantRequestInput } from '../core/assistant/types';
import type { CordisContext } from '../core/cordis';
import type { CardRecord, EdgeRecord } from '../core/types';

interface CardNodeData extends Record<string, unknown> {
  card: CardRecord;
  cordis: CordisContext;
  selectedBlockId: string | null;
  onSelectCard: (cardId: string) => void;
  onSelectBlock: (cardId: string, blockId: string) => void;
  onVarChange: (cardId: string, key: string, value: unknown) => void;
  onDispatch: (req: AssistantRequestInput) => void;
}

const CardNodeShell: React.FC<NodeProps<Node<CardNodeData>>> = ({ data }) => {
  const { card, cordis, selectedBlockId, onSelectCard, onSelectBlock, onVarChange, onDispatch } =
    data;
  return (
    <div
      style={{ width: card.state.width ?? 320 }}
      onClick={() => onSelectCard(card.id)}
      className="relative"
    >
      {card.state.inputPorts.map((p, i) => (
        <Handle
          key={p.id}
          id={p.id}
          type="target"
          position={Position.Left}
          style={{ top: `${Math.round(((i + 1) / (card.state.inputPorts.length + 1)) * 100)}%` }}
        />
      ))}

      <CardPreview
        card={card}
        cordis={cordis}
        selectedBlockId={selectedBlockId}
        onSelectBlock={(blockId) => onSelectBlock(card.id, blockId)}
        onVarChange={(k, v) => onVarChange(card.id, k, v)}
        onDispatch={onDispatch}
      />

      {card.state.outputPorts.map((p, i) => (
        <Handle
          key={p.id}
          id={p.id}
          type="source"
          position={Position.Right}
          style={{ top: `${Math.round(((i + 1) / (card.state.outputPorts.length + 1)) * 100)}%` }}
        />
      ))}
    </div>
  );
};

const NODE_TYPES = { card: CardNodeShell };

export interface CanvasViewProps {
  cards: Record<string, CardRecord>;
  edges: EdgeRecord[];
  cordis: CordisContext;
  selectedCardId: string | null;
  selectedBlockId: string | null;
  onSelectCard: (cardId: string) => void;
  onSelectBlock: (cardId: string, blockId: string) => void;
  onMoveCard: (cardId: string, x: number, y: number) => void;
  onConnectEdge: (edge: EdgeRecord) => void;
  onVarChange: (cardId: string, key: string, value: unknown) => void;
  onDispatch: (req: AssistantRequestInput) => void;
}

/** 薄画布壳子：React Flow 只负责拖拽、缩放与连线，卡片渲染全部经 Cordis 委托给 CardPreview */
export const CanvasView: React.FC<CanvasViewProps> = ({
  cards,
  edges,
  cordis,
  selectedCardId,
  selectedBlockId,
  onSelectCard,
  onSelectBlock,
  onMoveCard,
  onConnectEdge,
  onVarChange,
  onDispatch,
}) => {
  const nodes: Array<Node<CardNodeData>> = useMemo(
    () =>
      Object.values(cards).map((card) => ({
        id: card.id,
        type: 'card',
        position: { x: card.state.x, y: card.state.y },
        selected: card.id === selectedCardId,
        data: {
          card,
          cordis,
          selectedBlockId: card.id === selectedCardId ? selectedBlockId : null,
          onSelectCard,
          onSelectBlock,
          onVarChange,
          onDispatch,
        },
      })),
    [
      cards,
      cordis,
      selectedCardId,
      selectedBlockId,
      onSelectCard,
      onSelectBlock,
      onVarChange,
      onDispatch,
    ]
  );

  const flowEdges: Edge[] = useMemo(
    () =>
      edges.map((e) => ({
        id: e.id,
        source: e.source,
        sourceHandle: e.sourcePort,
        target: e.target,
        targetHandle: e.targetPort,
        animated: true,
      })),
    [edges]
  );

  const handleConnect = (conn: Connection) => {
    if (!conn.source || !conn.target) return;
    onConnectEdge({
      id: `edge-${conn.source}-${conn.target}-${Date.now()}`,
      source: conn.source,
      sourcePort: conn.sourceHandle ?? undefined,
      target: conn.target,
      targetPort: conn.targetHandle ?? undefined,
    });
  };

  return (
    <div className="h-full w-full">
      <ReactFlow
        nodes={nodes}
        edges={flowEdges}
        nodeTypes={NODE_TYPES}
        onNodeDragStop={(_e, node) =>
          onMoveCard(node.id, Math.round(node.position.x), Math.round(node.position.y))
        }
        onConnect={handleConnect}
        fitView
      >
        <Background gap={18} size={1} color="#cbd5e1" />
        <Controls />
      </ReactFlow>
    </div>
  );
};
