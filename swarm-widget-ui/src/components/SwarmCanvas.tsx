import React, { useEffect, useMemo, useState } from 'react';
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
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { Maximize, Minimize2, Maximize2, Network, Sparkles } from 'lucide-react';
import { AgentNodeData, ChatTurn } from '../types/swarm';
import { AgentNodeCard, AgentFlowNodeData } from './AgentNodeCard';

interface SwarmCanvasProps {
  turns: ChatTurn[];
  activeTurnId: string | null;
  onSelectTurn: (turnId: string) => void;
  agents: AgentNodeData[];
  selectedAgentId: string | null;
  cancellingAgentIds: Set<string>;
  onSelectAgent: (agentId: string) => void;
  onCancelAgent: (agentId: string) => void;
  onOpenFeedback: () => void;
  hasAnalyzerReport: boolean;
}

const nodeTypes = {
  agentCard: AgentNodeCard,
};

function layoutWithDagre(
  agents: AgentNodeData[],
  expandedIds: Set<string>
): Map<string, { x: number; y: number }> {
  const g = new dagre.graphlib.Graph();
  g.setDefaultEdgeLabel(() => ({}));
  g.setGraph({ rankdir: 'TB', nodesep: 48, ranksep: 72, marginx: 40, marginy: 40 });

  const idSet = new Set(agents.map((a) => a.agent_id));

  for (const agent of agents) {
    const expanded = expandedIds.has(agent.agent_id);
    const width = expanded ? 290 : 228;
    const height = expanded ? 210 : 96;
    g.setNode(agent.agent_id, { width, height });
  }

  for (const agent of agents) {
    if (agent.parent_id && idSet.has(agent.parent_id)) {
      g.setEdge(agent.parent_id, agent.agent_id);
    }
  }

  dagre.layout(g);

  const positions = new Map<string, { x: number; y: number }>();
  for (const agent of agents) {
    const n = g.node(agent.agent_id);
    if (n) {
      positions.set(agent.agent_id, {
        x: n.x - n.width / 2,
        y: n.y - n.height / 2,
      });
    } else {
      positions.set(agent.agent_id, { x: 0, y: 0 });
    }
  }
  return positions;
}

const SwarmCanvasInner: React.FC<SwarmCanvasProps> = ({
  turns,
  activeTurnId,
  onSelectTurn,
  agents,
  selectedAgentId,
  cancellingAgentIds,
  onSelectAgent,
  onCancelAgent,
  onOpenFeedback,
  hasAnalyzerReport,
}) => {
  const [expandedNodeIds, setExpandedNodeIds] = useState<Set<string>>(new Set());
  const { fitView } = useReactFlow();

  const resolvedTurnId = activeTurnId || (turns.length > 0 ? turns[turns.length - 1].turn_id : null);

  const turnAgents = useMemo(() => {
    if (!resolvedTurnId) return agents;
    const filtered = agents.filter(
      (a) => a.turn_id === resolvedTurnId || (!a.turn_id && turns[0]?.turn_id === resolvedTurnId)
    );
    return filtered;
  }, [agents, resolvedTurnId, turns]);

  const handleToggleExpand = (agentId: string) => {
    setExpandedNodeIds((prev) => {
      const next = new Set(prev);
      if (next.has(agentId)) next.delete(agentId);
      else next.add(agentId);
      return next;
    });
  };

  const { nodes, edges } = useMemo(() => {
    if (turnAgents.length === 0) {
      return { nodes: [] as Node[], edges: [] as Edge[] };
    }

    const posMap = layoutWithDagre(turnAgents, expandedNodeIds);
    const idSet = new Set(turnAgents.map((a) => a.agent_id));

    const builtNodes: Node[] = turnAgents.map((agent) => {
      const pos = posMap.get(agent.agent_id) || { x: 0, y: 0 };
      const flowData: AgentFlowNodeData = {
        ...agent,
        isExpanded: expandedNodeIds.has(agent.agent_id),
        isCancelling: cancellingAgentIds.has(agent.agent_id),
        onToggleExpand: handleToggleExpand,
        onCancelAgent,
      };
      return {
        id: agent.agent_id,
        type: 'agentCard',
        position: pos,
        data: flowData,
        selected: agent.agent_id === selectedAgentId,
      };
    });

    const builtEdges: Edge[] = turnAgents
      .filter((a) => a.parent_id && idSet.has(a.parent_id))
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

    return { nodes: builtNodes, edges: builtEdges };
  }, [turnAgents, expandedNodeIds, selectedAgentId, cancellingAgentIds, onCancelAgent]);

  // Auto fit view whenever turn or node count changes
  useEffect(() => {
    if (nodes.length === 0) return;
    const timer = window.setTimeout(() => {
      fitView({ padding: 0.25, duration: 280, maxZoom: 1.1 });
    }, 50);
    return () => window.clearTimeout(timer);
  }, [nodes.length, resolvedTurnId, fitView]);

  const allExpanded = turnAgents.length > 0 && turnAgents.every((a) => expandedNodeIds.has(a.agent_id));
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
                  onClick={() => fitView({ padding: 0.25, duration: 280, maxZoom: 1.1 })}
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

      {/* Main Graph Area */}
      <div className="relative flex-1">
        {isEmpty ? (
          <div className="flex h-full flex-col items-center justify-center px-6 text-center">
            <Network className="mb-3 h-7 w-7 text-zinc-700" />
            <p className="text-sm font-medium text-zinc-300">No active agent graph yet</p>
            <p className="mt-1 max-w-xs text-xs text-zinc-500">
              Send a message below to watch agents spawn, delegate, and execute in real time.
            </p>
          </div>
        ) : (
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            fitView
            fitViewOptions={{ padding: 0.25, maxZoom: 1.1 }}
            onNodeClick={(_, node) => onSelectAgent(node.id)}
            minZoom={0.25}
            maxZoom={1.75}
            proOptions={{ hideAttribution: true }}
          >
            <Background variant={BackgroundVariant.Dots} gap={24} size={1} color="#1E1E26" />
            <Controls
              position="bottom-left"
              showInteractive={false}
              className="!border !border-zinc-800 !bg-[#131318] !fill-zinc-400 !shadow-none [&>button]:!border-zinc-800 [&>button]:!bg-[#131318] [&>button:hover]:!bg-zinc-800"
            />
          </ReactFlow>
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
