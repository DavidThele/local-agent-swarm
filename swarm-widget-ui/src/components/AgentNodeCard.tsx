import React from 'react';
import { Handle, Position, NodeProps } from '@xyflow/react';
import {
  AlertTriangle,
  CheckCircle2,
  Cog,
  Cpu,
  GitFork,
  HelpCircle,
  Loader2,
  Maximize2,
  Minimize2,
  OctagonX,
  ShieldAlert,
  UserCheck,
} from 'lucide-react';
import { AgentNodeData } from '../types/swarm';

export interface AgentFlowNodeData extends AgentNodeData {
  isExpanded?: boolean;
  isCancelling?: boolean;
  onToggleExpand?: (agentId: string) => void;
  onCancelAgent?: (agentId: string) => void;
}

function humanRoleTitle(node: AgentFlowNodeData): string {
  if (node.role_key === 'quick_chat') return 'Assistant';
  if (node.type === 'Main') return 'Main Orchestrator';
  if (node.type === 'Sub') return 'Sub-Orchestrator';
  return 'Worker';
}

const AgentNodeCardComponent: React.FC<NodeProps> = ({ data, selected }) => {
  const node = data as unknown as AgentFlowNodeData;
  const isExpanded = Boolean(node.isExpanded);
  const hasBlocker = Boolean(node.active_blocker);
  const costUsd =
    typeof node.cost_usd === 'number' && Number.isFinite(node.cost_usd) ? node.cost_usd : 0;
  const currentIter = node.current_iteration ?? 0;
  const maxIter = node.max_iterations ?? 0;
  const isActive =
    node.status === 'booting' || node.status === 'executing' || node.status === 'waiting';

  const RoleIcon = node.type === 'Main' ? Cpu : node.type === 'Sub' ? GitFork : Cog;

  const statusLabel = hasBlocker
    ? 'Needs Input'
    : node.status === 'booting'
    ? 'Thinking'
    : node.status === 'executing'
    ? 'Running'
    : node.status === 'waiting'
    ? 'Waiting'
    : node.status === 'completed'
    ? 'Done'
    : 'Failed';

  const borderClass = hasBlocker
    ? 'border-amber-500/70 bg-[#17140E]'
    : node.status === 'failed'
    ? 'border-rose-500/50 bg-[#171113]'
    : node.status === 'completed'
    ? 'border-emerald-500/40 bg-[#101613]'
    : selected
    ? 'border-zinc-400 bg-[#16161B]'
    : 'border-zinc-800 bg-[#131318] hover:border-zinc-700';

  const statusBadgeClass = hasBlocker
    ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
    : node.status === 'failed'
    ? 'bg-rose-500/15 text-rose-300 border-rose-500/30'
    : node.status === 'completed'
    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
    : 'bg-zinc-800/90 text-zinc-300 border-zinc-700/80';

  // =========================================================================
  // COMPACT PILL CARD (DEFAULT) — Readable at a glance, never a mystery circle
  // =========================================================================
  if (!isExpanded) {
    return (
      <div
        data-agent-node={node.agent_id}
        className={`relative w-[228px] cursor-pointer rounded-xl border px-3 py-2.5 text-left shadow-lg transition-colors ${borderClass} ${
          selected ? 'ring-1 ring-zinc-300/40' : ''
        }`}
      >
        {node.type !== 'Main' && (
          <Handle
            type="target"
            position={Position.Top}
            className="!h-2 !w-2 !border-0 !bg-zinc-600"
          />
        )}

        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            {isActive ? (
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-zinc-200" />
            ) : node.status === 'completed' ? (
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
            ) : (
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
            )}
            <span className="truncate text-xs font-semibold text-zinc-100">
              {humanRoleTitle(node)}
            </span>
          </div>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              node.onToggleExpand?.(node.agent_id);
            }}
            className="rounded p-0.5 text-zinc-500 transition hover:bg-zinc-800 hover:text-zinc-200"
            title="Expand card"
          >
            <Maximize2 className="h-3 w-3" />
          </button>
        </div>

        <p className="mt-1.5 line-clamp-1 text-[11px] text-zinc-400">
          {node.instructions || node.agent_id}
        </p>

        <div className="mt-2 flex items-center justify-between gap-2">
          <span
            className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${statusBadgeClass}`}
          >
            {statusLabel}
          </span>
          <span className="font-mono text-[10px] text-zinc-500">
            Step {currentIter} • ${costUsd.toFixed(2)}
          </span>
        </div>

        {node.type !== 'Worker' && (
          <Handle
            type="source"
            position={Position.Bottom}
            className="!h-2 !w-2 !border-0 !bg-zinc-600"
          />
        )}
      </div>
    );
  }

  // =========================================================================
  // EXPANDED CARD — Detailed Agent Inspector Card
  // =========================================================================
  return (
    <div
      data-agent-node={node.agent_id}
      className={`relative w-[290px] rounded-xl border p-3.5 text-left shadow-2xl transition-colors ${borderClass} ${
        selected ? 'ring-1 ring-zinc-300/40' : ''
      }`}
    >
      {node.type !== 'Main' && (
        <Handle
          type="target"
          position={Position.Top}
          className="!h-2 !w-2 !border-0 !bg-zinc-500"
        />
      )}

      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-zinc-800/80 pb-2">
        <div className="flex min-w-0 items-center gap-2">
          <RoleIcon className="h-4 w-4 shrink-0 text-zinc-300" />
          <div className="min-w-0">
            <div className="truncate text-xs font-semibold text-zinc-100">
              {humanRoleTitle(node)}
            </div>
            <div className="truncate font-mono text-[10px] text-zinc-500">{node.agent_id}</div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <span
            className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${statusBadgeClass}`}
          >
            {statusLabel}
          </span>
          {node.onToggleExpand && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                node.onToggleExpand?.(node.agent_id);
              }}
              className="rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
              title="Collapse card"
            >
              <Minimize2 className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>

      {/* Instructions */}
      <p className="mt-2.5 line-clamp-3 text-xs leading-relaxed text-zinc-300">
        {node.instructions}
      </p>

      {/* Final Output Preview */}
      {node.final_output && (
        <div className="mt-2 rounded-lg bg-[#0B0B0E] p-2 text-[11px] leading-relaxed text-zinc-300 line-clamp-3">
          {node.final_output}
        </div>
      )}

      {/* Active HITL Banner */}
      {hasBlocker && node.active_blocker && (
        <div className="mt-2.5 flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-[11px] font-medium text-amber-300">
          {node.active_blocker.blocker_type === 'Security' && (
            <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
          )}
          {node.active_blocker.blocker_type === 'Question' && (
            <HelpCircle className="h-3.5 w-3.5 shrink-0" />
          )}
          {node.active_blocker.blocker_type === 'Action' && (
            <UserCheck className="h-3.5 w-3.5 shrink-0" />
          )}
          <span className="truncate">{node.active_blocker.prompt_text}</span>
        </div>
      )}

      {/* Footer Metrics */}
      <div className="mt-3 flex items-center justify-between border-t border-zinc-800/80 pt-2 font-mono text-[10.5px] text-zinc-400">
        <div className="flex items-center gap-2">
          <span>${costUsd.toFixed(3)}</span>
          {node.thinking_level && (
            <span className="rounded bg-zinc-800/90 px-1.5 py-0.5 text-[9.5px] text-zinc-400">
              {node.thinking_level}
            </span>
          )}
        </div>
        <span className={node.status === 'failed' ? 'text-rose-400' : 'text-zinc-400'}>
          Step {currentIter}/{maxIter}
        </span>
      </div>

      {/* Cancel Action (Active Nodes Only) */}
      {node.onCancelAgent && isActive && (
        <button
          type="button"
          disabled={Boolean(node.isCancelling)}
          onClick={(e) => {
            e.stopPropagation();
            node.onCancelAgent?.(node.agent_id);
          }}
          className="mt-2.5 flex w-full items-center justify-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-950/30 px-2.5 py-1.5 text-[11px] font-medium text-rose-300 transition hover:border-rose-500/70 hover:bg-rose-950/50 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <OctagonX className="h-3.5 w-3.5" />
          <span>{node.isCancelling ? 'Stopping...' : 'Stop Agent'}</span>
        </button>
      )}

      {node.type !== 'Worker' && (
        <Handle
          type="source"
          position={Position.Bottom}
          className="!h-2 !w-2 !border-0 !bg-zinc-500"
        />
      )}
    </div>
  );
};

export const AgentNodeCard = React.memo(AgentNodeCardComponent);
