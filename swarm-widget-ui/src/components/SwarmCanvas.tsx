import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dagre from 'dagre';
import {
  ReactFlow,
  Background,
  Controls,
  Node,
  Edge,
  ReactFlowProvider,
  BackgroundVariant,
  useReactFlow,
  useNodesState,
  useEdgesState,
  useNodesInitialized,
  getViewportForBounds,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { Maximize, Minimize2, Maximize2, Network, RotateCcw, Sparkles } from 'lucide-react';
import { AgentNodeData, ChatTurn } from '../types/swarm';
import { AgentNodeCard, AgentFlowNodeData } from './AgentNodeCard';

interface SwarmCanvasProps {
  turns: ChatTurn[];
  activeTurnId: string | null;
  onSelectTurn: (turnId: string) => void;
  agents: AgentNodeData[];
  selectedAgentId: string | null;
  cancellingAgentIds: Set<string>;
  isAnyRunning?: boolean;
  onSelectAgent: (agentId: string) => void;
  onCancelAgent: (agentId: string) => void;
  onRetryTurn?: (turn: ChatTurn) => void;
  onOpenFeedback: () => void;
  hasAnalyzerReport: boolean;
}

const nodeTypes = {
  agentCard: AgentNodeCard,
};

const PRO_OPTIONS = { hideAttribution: true };

const COMPACT_NODE_WIDTH = 228;
const COMPACT_NODE_HEIGHT = 96;
const EXPANDED_NODE_WIDTH = 290;
const EXPANDED_NODE_HEIGHT = 210;

const MIN_ZOOM = 0.25;
const MAX_FIT_ZOOM = 1.1;
const FIT_PADDING = 0.22;

interface NodeRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

function layoutWithDagre(
  agents: AgentNodeData[],
  expandedIds: Set<string>
): Map<string, NodeRect> {
  const g = new dagre.graphlib.Graph();
  g.setDefaultEdgeLabel(() => ({}));
  g.setGraph({ rankdir: 'TB', nodesep: 48, ranksep: 72, marginx: 40, marginy: 40 });

  const idSet = new Set(agents.map((a) => a.agent_id));

  for (const agent of agents) {
    const expanded = expandedIds.has(agent.agent_id);
    const width = expanded ? EXPANDED_NODE_WIDTH : COMPACT_NODE_WIDTH;
    const height = expanded ? EXPANDED_NODE_HEIGHT : COMPACT_NODE_HEIGHT;
    g.setNode(agent.agent_id, { width, height });
  }

  for (const agent of agents) {
    if (agent.parent_id && agent.parent_id !== agent.agent_id && idSet.has(agent.parent_id)) {
      g.setEdge(agent.parent_id, agent.agent_id);
    }
  }

  dagre.layout(g);

  const positions = new Map<string, NodeRect>();
  agents.forEach((agent, idx) => {
    const expanded = expandedIds.has(agent.agent_id);
    const fallbackW = expanded ? EXPANDED_NODE_WIDTH : COMPACT_NODE_WIDTH;
    const fallbackH = expanded ? EXPANDED_NODE_HEIGHT : COMPACT_NODE_HEIGHT;
    const n = g.node(agent.agent_id);
    if (n && Number.isFinite(n.x) && Number.isFinite(n.y)) {
      const w = Number.isFinite(n.width) && n.width > 0 ? n.width : fallbackW;
      const h = Number.isFinite(n.height) && n.height > 0 ? n.height : fallbackH;
      positions.set(agent.agent_id, {
        x: n.x - w / 2,
        y: n.y - h / 2,
        width: w,
        height: h,
      });
    } else {
      positions.set(agent.agent_id, {
        x: 0,
        y: idx * 140,
        width: fallbackW,
        height: fallbackH,
      });
    }
  });
  return positions;
}

const SwarmCanvasInner: React.FC<SwarmCanvasProps> = ({
  turns,
  activeTurnId,
  onSelectTurn,
  agents,
  selectedAgentId,
  cancellingAgentIds,
  isAnyRunning = false,
  onSelectAgent,
  onCancelAgent,
  onRetryTurn,
  onOpenFeedback,
  hasAnalyzerReport,
}) => {
  const [expandedNodeIds, setExpandedNodeIds] = useState<Set<string>>(new Set());
  const [nodes, setNodes, onNodesChange] = useNodesState<Node>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const { setViewport, getNodes } = useReactFlow();
  const nodesInitialized = useNodesInitialized();
  const canvasContainerRef = useRef<HTMLDivElement>(null);
  const lastLayoutMapRef = useRef<Map<string, NodeRect>>(new Map());
  const lastFittedKeyRef = useRef<string>('');

  const resolvedTurnId =
    activeTurnId || (turns.length > 0 ? turns[turns.length - 1].turn_id : null);

  // Deduplicate agents per turn by agent_id (latest wins) so dagre & ReactFlow never collide
  const turnAgents = useMemo(() => {
    const filtered = !resolvedTurnId
      ? agents
      : agents.filter(
          (a) => a.turn_id === resolvedTurnId || (!a.turn_id && turns[0]?.turn_id === resolvedTurnId)
        );
    const byId = new Map<string, AgentNodeData>();
    for (const a of filtered) {
      if (a.agent_id) byId.set(a.agent_id, a);
    }
    return Array.from(byId.values());
  }, [agents, resolvedTurnId, turns]);

  const handleToggleExpand = useCallback((agentId: string) => {
    setExpandedNodeIds((prev) => {
      const next = new Set(prev);
      if (next.has(agentId)) next.delete(agentId);
      else next.add(agentId);
      return next;
    });
  }, []);

  // Safely compute and apply a finite viewport transform directly from known node rects,
  // avoiding @xyflow/react v12's fitViewQueued/ResizeObserver race that can emit NaN transforms.
  const safeFitViewport = useCallback(
    (duration = 180) => {
      const container = canvasContainerRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      if (!Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width < 20 || rect.height < 20) {
        return;
      }

      const flowNodes = getNodes();
      const layoutMap = lastLayoutMapRef.current;

      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;

      if (flowNodes.length > 0) {
        for (const n of flowNodes) {
          const fallback = layoutMap.get(n.id);
          const x = Number.isFinite(n.position?.x) ? n.position.x : fallback?.x ?? 0;
          const y = Number.isFinite(n.position?.y) ? n.position.y : fallback?.y ?? 0;
          const w =
            (n.measured?.width && n.measured.width > 0 ? n.measured.width : undefined) ??
            (n.initialWidth && n.initialWidth > 0 ? n.initialWidth : undefined) ??
            fallback?.width ??
            COMPACT_NODE_WIDTH;
          const h =
            (n.measured?.height && n.measured.height > 0 ? n.measured.height : undefined) ??
            (n.initialHeight && n.initialHeight > 0 ? n.initialHeight : undefined) ??
            fallback?.height ??
            COMPACT_NODE_HEIGHT;
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x + w > maxX) maxX = x + w;
          if (y + h > maxY) maxY = y + h;
        }
      } else if (layoutMap.size > 0) {
        for (const r of layoutMap.values()) {
          if (r.x < minX) minX = r.x;
          if (r.y < minY) minY = r.y;
          if (r.x + r.width > maxX) maxX = r.x + r.width;
          if (r.y + r.height > maxY) maxY = r.y + r.height;
        }
      }

      if (!Number.isFinite(minX) || !Number.isFinite(minY) || !Number.isFinite(maxX) || !Number.isFinite(maxY)) {
        return;
      }

      const bounds = {
        x: minX,
        y: minY,
        width: Math.max(1, maxX - minX),
        height: Math.max(1, maxY - minY),
      };

      const vp = getViewportForBounds(
        bounds,
        rect.width,
        rect.height,
        MIN_ZOOM,
        MAX_FIT_ZOOM,
        FIT_PADDING
      );

      if (
        Number.isFinite(vp.x) &&
        Number.isFinite(vp.y) &&
        Number.isFinite(vp.zoom) &&
        vp.zoom > 0
      ) {
        setViewport(vp, { duration });
      }
    },
    [getNodes, setViewport]
  );

  // Sync agent updates into ReactFlow's internal node/edge state while preserving measured dimensions
  useEffect(() => {
    if (turnAgents.length === 0) {
      lastLayoutMapRef.current = new Map();
      lastFittedKeyRef.current = '';
      setNodes([]);
      setEdges([]);
      return;
    }

    const posMap = layoutWithDagre(turnAgents, expandedNodeIds);
    lastLayoutMapRef.current = posMap;
    const idSet = new Set(turnAgents.map((a) => a.agent_id));

    setNodes((prevNodes) => {
      const prevById = new Map(prevNodes.map((n) => [n.id, n]));
      return turnAgents.map((agent) => {
        const isExpanded = expandedNodeIds.has(agent.agent_id);
        const layout = posMap.get(agent.agent_id) || {
          x: 0,
          y: 0,
          width: isExpanded ? EXPANDED_NODE_WIDTH : COMPACT_NODE_WIDTH,
          height: isExpanded ? EXPANDED_NODE_HEIGHT : COMPACT_NODE_HEIGHT,
        };
        const prev = prevById.get(agent.agent_id);
        const prevExpanded = Boolean((prev?.data as AgentFlowNodeData | undefined)?.isExpanded);

        const flowData: AgentFlowNodeData = {
          ...agent,
          isExpanded,
          isCancelling: cancellingAgentIds.has(agent.agent_id),
          onToggleExpand: handleToggleExpand,
          onCancelAgent,
        };

        return {
          id: agent.agent_id,
          type: 'agentCard',
          position: { x: layout.x, y: layout.y },
          initialWidth: layout.width,
          initialHeight: layout.height,
          ...(prev?.measured && prevExpanded === isExpanded ? { measured: prev.measured } : {}),
          data: flowData,
          selected: agent.agent_id === selectedAgentId,
        };
      });
    });

    const builtEdges: Edge[] = turnAgents
      .filter((a) => a.parent_id && a.parent_id !== a.agent_id && idSet.has(a.parent_id))
      .map((agent) => {
        const isActive = agent.status === 'executing' || agent.status === 'booting';
        const isFailed = agent.status === 'failed';
        const isCompleted = agent.status === 'completed';
        return {
          id: `edge_${agent.parent_id}_${agent.agent_id}`,
          source: agent.parent_id!,
          target: agent.agent_id,
          type: 'smoothstep',
          animated: isActive,
          style: {
            stroke: isFailed
              ? '#f43f5e'
              : isCompleted
              ? '#10b981'
              : isActive
              ? '#a1a1aa'
              : '#3f3f46',
            strokeWidth: 1.75,
          },
        };
      });

    setEdges(builtEdges);
  }, [
    turnAgents,
    expandedNodeIds,
    selectedAgentId,
    cancellingAgentIds,
    handleToggleExpand,
    onCancelAgent,
    setNodes,
    setEdges,
  ]);

  // Structural key so we refit cleanly when nodes spawn/expand or turn switches,
  // without re-triggering viewport transforms on every status/cost tick.
  const layoutKey = useMemo(() => {
    const ids = turnAgents.map((a) => a.agent_id).join(',');
    const expanded = Array.from(expandedNodeIds).sort().join(',');
    return `${resolvedTurnId || 'none'}|${ids}|${expanded}`;
  }, [resolvedTurnId, turnAgents, expandedNodeIds]);

  useEffect(() => {
    if (turnAgents.length === 0) return;
    if (lastFittedKeyRef.current === layoutKey) return;

    const raf = window.requestAnimationFrame(() => {
      safeFitViewport(lastFittedKeyRef.current ? 180 : 0);
      lastFittedKeyRef.current = layoutKey;
    });
    return () => window.cancelAnimationFrame(raf);
  }, [layoutKey, nodesInitialized, turnAgents.length, safeFitViewport]);

  const allExpanded =
    turnAgents.length > 0 && turnAgents.every((a) => expandedNodeIds.has(a.agent_id));
  const isEmpty = turnAgents.length === 0;

  return (
    <div id="swarm-canvas-viewport" className="relative flex h-full w-full flex-col bg-[#0B0B0E]">
      {/* Turn Selector Tab Bar */}
      {turns.length > 0 && (
        <div className="flex items-center justify-between gap-2 border-b border-zinc-800/80 bg-[#0E0E12] px-3 py-1.5">
          <div className="flex flex-1 items-center gap-1.5 overflow-x-auto">
            {turns.map((t) => {
              const active = t.turn_id === resolvedTurnId;
              return (
                <button
                  key={t.turn_id}
                  type="button"
                  onClick={() => onSelectTurn(t.turn_id)}
                  className={`flex shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs transition ${
                    active
                      ? 'border-zinc-700 bg-zinc-800/90 font-medium text-zinc-100'
                      : 'border-transparent bg-transparent text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200'
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      t.status === 'running'
                        ? 'bg-zinc-200 animate-pulse'
                        : t.status === 'completed'
                        ? 'bg-emerald-400'
                        : 'bg-rose-400'
                    }`}
                  />
                  <span className="max-w-[180px] truncate">{t.label}</span>
                </button>
              );
            })}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {(() => {
              const activeTurn = turns.find((t) => t.turn_id === resolvedTurnId);
              const mainNode = turnAgents.find((a) => a.agent_id === 'main' || a.type === 'Main');
              const activeTurnFailed =
                activeTurn &&
                activeTurn.status !== 'running' &&
                (activeTurn.status === 'failed' || mainNode?.status === 'failed');
              if (!activeTurnFailed || !onRetryTurn) return null;
              return (
                <button
                  type="button"
                  disabled={isAnyRunning}
                  onClick={() => onRetryTurn(activeTurn)}
                  title="Retry failed main orchestrator prompt"
                  className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-1 text-[11px] font-medium text-rose-300 transition hover:border-rose-500/70 hover:bg-rose-500/20 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <RotateCcw className="h-3 w-3" />
                  <span>Retry</span>
                </button>
              );
            })()}
            {!isEmpty && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    if (allExpanded) {
                      setExpandedNodeIds(new Set());
                    } else {
                      setExpandedNodeIds(new Set(turnAgents.map((a) => a.agent_id)));
                    }
                  }}
                  title={allExpanded ? 'Collapse all cards' : 'Expand all cards'}
                  className="inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-[#141418] px-2 py-1 text-[11px] text-zinc-400 transition hover:border-zinc-700 hover:text-zinc-200"
                >
                  {allExpanded ? (
                    <Minimize2 className="h-3 w-3" />
                  ) : (
                    <Maximize2 className="h-3 w-3" />
                  )}
                  <span className="hidden md:inline">{allExpanded ? 'Collapse' : 'Expand'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => safeFitViewport(200)}
                  title="Fit graph to view"
                  className="inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-[#141418] px-2 py-1 text-[11px] text-zinc-400 transition hover:border-zinc-700 hover:text-zinc-200"
                >
                  <Maximize className="h-3 w-3" />
                  <span className="hidden md:inline">Fit</span>
                </button>
              </>
            )}

            <button
              type="button"
              onClick={onOpenFeedback}
              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                hasAnalyzerReport
                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:border-emerald-500/60'
                  : 'border-zinc-800 bg-[#141418] text-zinc-300 hover:border-zinc-700 hover:text-white'
              }`}
            >
              <Sparkles className="h-3 w-3" />
              <span>{hasAnalyzerReport ? 'View Analysis' : 'Analyze Run'}</span>
            </button>
          </div>
        </div>
      )}

      {/* Main Graph Area — keep ReactFlow mounted so spawning the first/next node never races mount */}
      <div ref={canvasContainerRef} className="relative min-h-0 flex-1 w-full">
        <ReactFlow
          nodes={nodes}
          edges={edges}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          nodeTypes={nodeTypes}
          onNodeClick={(_, node) => onSelectAgent(node.id)}
          minZoom={MIN_ZOOM}
          maxZoom={1.75}
          proOptions={PRO_OPTIONS}
        >
          <Background variant={BackgroundVariant.Dots} gap={24} size={1} color="#1E1E26" />
          {!isEmpty && (
            <Controls
              position="bottom-left"
              showInteractive={false}
              className="!border !border-zinc-800 !bg-[#131318] !fill-zinc-400 !shadow-none [&>button]:!border-zinc-800 [&>button]:!bg-[#131318] [&>button:hover]:!bg-zinc-800"
            />
          )}
        </ReactFlow>

        {isEmpty && (
          <div className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center bg-[#0B0B0E]/90 px-6 text-center">
            <Network className="mb-3 h-7 w-7 text-zinc-700" />
            <p className="text-sm font-medium text-zinc-300">No active agent graph yet</p>
            <p className="mt-1 max-w-xs text-xs text-zinc-500">
              Send a message below to watch agents spawn, delegate, and execute in real time.
            </p>
          </div>
        )}
      </div>
    </div>
  );
};

export const SwarmCanvas: React.FC<SwarmCanvasProps> = (props) => (
  <ReactFlowProvider>
    <SwarmCanvasInner {...props} />
  </ReactFlowProvider>
);
