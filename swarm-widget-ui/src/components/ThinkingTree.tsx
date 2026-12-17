import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Cog,
  Cpu,
  GitFork,
  Loader2,
  Terminal,
  Wrench,
} from 'lucide-react';
import { AgentIterationEvent, AgentNodeData, CommandEvent } from '../types/swarm';
import { formatDuration } from '../utils/formatDuration';

interface ThinkingTreeProps {
  agents: AgentNodeData[];
  logs: CommandEvent[];
  iterations: AgentIterationEvent[];
  isRunning: boolean;
  durationSec?: number;
}

function cleanXmlPreview(raw: string): string {
  if (!raw) return '';
  return raw
    .replace(/\]\]\]\]><!\[CDATA\[>/g, ']]>')
    .replace(/<!\[CDATA\[/g, '')
    .replace(/\]\]>/g, '')
    .replace(/<\/?[A-Z][A-Za-z0-9_]*(\s+[a-zA-Z0-9_-]+="[^"]*")*\s*\/?>/g, ' ')
    .replace(/^\[STATUS_DONE\]\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function humanRoleName(agent: AgentNodeData): string {
  if (agent.role_key === 'quick_chat') return 'Assistant';
  if (agent.type === 'Main') return 'Main Orchestrator';
  if (agent.type === 'Sub') return 'Sub-Orchestrator';
  return 'Worker';
}

interface AgentBranchProps {
  agent: AgentNodeData;
  childrenMap: Map<string, AgentNodeData[]>;
  logsByAgent: Map<string, CommandEvent[]>;
  itersByAgent: Map<string, AgentIterationEvent[]>;
  depth: number;
}

const AgentBranch: React.FC<AgentBranchProps> = ({
  agent,
  childrenMap,
  logsByAgent,
  itersByAgent,
  depth,
}) => {
  const [showDetails, setShowDetails] = useState(false);
  const [expandedItems, setExpandedItems] = useState<Record<string, boolean>>({});

  const childAgents = childrenMap.get(agent.agent_id) || [];
  const agentLogs = logsByAgent.get(agent.agent_id) || [];
  const agentIters = itersByAgent.get(agent.agent_id) || [];
  const hasExpandableDetails = agentLogs.length > 0 || agentIters.length > 0;

  const isActive = agent.status === 'booting' || agent.status === 'executing' || agent.status === 'waiting';
  const RoleIcon = agent.type === 'Main' ? Cpu : agent.type === 'Sub' ? GitFork : Cog;

  const toggleItem = (id: string) =>
    setExpandedItems((prev) => ({ ...prev, [id]: !prev[id] }));

  return (
    <div className={depth > 0 ? 'ml-4 border-l border-zinc-800/80 pl-3.5' : ''}>
      <div className="rounded-xl border border-zinc-800/80 bg-[#121216] p-3">
        {/* Agent Header */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            {isActive ? (
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-zinc-300" />
            ) : agent.status === 'completed' ? (
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400/90" />
            ) : (
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
            )}
            <RoleIcon className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
            <span className="truncate text-xs font-medium text-zinc-100">
              {humanRoleName(agent)}
            </span>
            <span className="truncate font-mono text-[10.5px] text-zinc-500">
              {agent.agent_id}
            </span>
            {agent.thinking_level && (
              <span className="rounded bg-zinc-800/90 px-1.5 py-0.5 text-[10px] text-zinc-400">
                {agent.thinking_level}
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-2 font-mono text-[10.5px] text-zinc-500">
            <span>
              {agent.current_iteration} {agent.current_iteration === 1 ? 'step' : 'steps'}
            </span>
            <span>${agent.cost_usd.toFixed(3)}</span>
          </div>
        </div>

        {/* Default visible info: Instructions + Output */}
        {agent.instructions && (
          <div className="mt-2 text-xs leading-relaxed text-zinc-300">
            <span className="mr-1.5 text-[10.5px] font-medium uppercase tracking-wide text-zinc-500">
              Task
            </span>
            <span>{agent.instructions}</span>
          </div>
        )}

        {agent.final_output && (
          <div className="mt-1.5 rounded-lg bg-[#0D0D11] px-2.5 py-2 text-xs leading-relaxed text-zinc-300">
            <span className="mr-1.5 text-[10.5px] font-medium uppercase tracking-wide text-emerald-400/80">
              Output
            </span>
            <span className="whitespace-pre-wrap">
              {agent.final_output.length > 320
                ? `${agent.final_output.slice(0, 320)}...`
                : agent.final_output}
            </span>
          </div>
        )}

        {agent.status === 'failed' && agent.error_line && (
          <div className="mt-1.5 rounded-lg border border-rose-900/60 bg-rose-950/20 px-2.5 py-1.5 font-mono text-[11px] text-rose-300">
            {agent.error_line}
          </div>
        )}

        {/* Expandable Tool Calls & Iterations */}
        {hasExpandableDetails && (
          <div className="mt-2">
            <button
              type="button"
              onClick={() => setShowDetails((v) => !v)}
              className="flex items-center gap-1.5 text-[11px] text-zinc-400 transition hover:text-zinc-200"
            >
              {showDetails ? (
                <ChevronDown className="h-3 w-3" />
              ) : (
                <ChevronRight className="h-3 w-3" />
              )}
              <Wrench className="h-3 w-3 text-zinc-500" />
              <span>
                {agentLogs.length} tool {agentLogs.length === 1 ? 'call' : 'calls'}
                {agentIters.length > 0 ? ` • ${agentIters.length} iterations` : ''}
              </span>
            </button>

            {showDetails && (
              <div className="mt-2 space-y-1.5">
                {agentIters.map((iter) => {
                  const iterKey = `iter_${iter.id}`;
                  const open = Boolean(expandedItems[iterKey]);
                  const iterLogs = agentLogs.filter((l) => l.iteration === iter.iteration);
                  return (
                    <div
                      key={iter.id}
                      className="rounded-lg border border-zinc-800/70 bg-[#0D0D11]"
                    >
                      <button
                        type="button"
                        onClick={() => toggleItem(iterKey)}
                        className="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-[11px] text-zinc-400 hover:text-zinc-200"
                      >
                        <div className="flex min-w-0 items-center gap-1.5">
                          {open ? (
                            <ChevronDown className="h-3 w-3 shrink-0" />
                          ) : (
                            <ChevronRight className="h-3 w-3 shrink-0" />
                          )}
                          <span className="font-mono font-medium text-zinc-300">
                            Iteration {iter.iteration}
                          </span>
                          <span className="truncate text-zinc-500">
                            {cleanXmlPreview(iter.raw_output).slice(0, 64)}
                          </span>
                        </div>
                        <span className="shrink-0 font-mono text-[10px] text-zinc-600">
                          {formatDuration(iter.thinking_sec)}
                        </span>
                      </button>

                      {open && (
                        <div className="border-t border-zinc-800/70 px-2.5 py-2 space-y-2">
                          {iter.raw_output && (
                            <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded bg-[#09090C] p-2 font-mono text-[11px] leading-relaxed text-zinc-300">
                              {iter.raw_output}
                            </pre>
                          )}
                          {iterLogs.map((log) => (
                            <div
                              key={log.id}
                              className="rounded border border-zinc-800/60 bg-[#111115] p-2 font-mono text-[11px]"
                            >
                              <div className="flex items-center justify-between text-zinc-400">
                                <span className="font-semibold text-zinc-200">
                                  {log.command_type}
                                </span>
                                <span className="text-[10px] text-zinc-600">{log.timestamp}</span>
                              </div>
                              {log.result_output && (
                                <pre className="mt-1 max-h-36 overflow-auto whitespace-pre-wrap text-[10.5px] text-zinc-400">
                                  {log.result_output}
                                </pre>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}

                {/* Tool calls without explicit iteration records */}
                {agentLogs
                  .filter((l) => !agentIters.some((it) => it.iteration === l.iteration))
                  .map((log) => {
                    const logKey = `log_${log.id}`;
                    const open = Boolean(expandedItems[logKey]);
                    return (
                      <div
                        key={log.id}
                        className="rounded-lg border border-zinc-800/70 bg-[#0D0D11]"
                      >
                        <button
                          type="button"
                          onClick={() => toggleItem(logKey)}
                          className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left font-mono text-[11px] text-zinc-400 hover:text-zinc-200"
                        >
                          {open ? (
                            <ChevronDown className="h-3 w-3 shrink-0" />
                          ) : (
                            <ChevronRight className="h-3 w-3 shrink-0" />
                          )}
                          <Terminal className="h-3 w-3 shrink-0 text-zinc-500" />
                          <span className="shrink-0 font-semibold text-zinc-200">
                            {log.command_type}
                          </span>
                          <span className="min-w-0 flex-1 truncate text-zinc-500">
                            {cleanXmlPreview(log.payload)}
                          </span>
                          <span className="shrink-0 text-[10px] text-zinc-600">
                            {log.timestamp}
                          </span>
                        </button>
                        {open && (
                          <div className="border-t border-zinc-800/70 px-2.5 py-2 space-y-1.5">
                            {log.payload && (
                              <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded bg-[#09090C] p-2 font-mono text-[11px] text-zinc-300">
                                {log.payload}
                              </pre>
                            )}
                            {log.result_output && (
                              <pre
                                className={`max-h-40 overflow-auto whitespace-pre-wrap border-l-2 pl-2 font-mono text-[11px] ${
                                  log.is_error
                                    ? 'border-rose-500/60 text-rose-300'
                                    : 'border-zinc-700 text-zinc-400'
                                }`}
                              >
                                {log.result_output}
                              </pre>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Recursive child agents */}
      {childAgents.length > 0 && (
        <div className="mt-2 space-y-2">
          {childAgents.map((child) => (
            <AgentBranch
              key={child.agent_id}
              agent={child}
              childrenMap={childrenMap}
              logsByAgent={logsByAgent}
              itersByAgent={itersByAgent}
              depth={depth + 1}
            />
          ))}
        </div>
      )}
    </div>
  );
};

export const ThinkingTree: React.FC<ThinkingTreeProps> = ({
  agents,
  logs,
  iterations,
  isRunning,
  durationSec,
}) => {
  const [isOpen, setIsOpen] = useState(false);

  const { roots, childrenMap, logsByAgent, itersByAgent, totalCost } = useMemo(() => {
    const cMap = new Map<string, AgentNodeData[]>();
    const agentIds = new Set(agents.map((a) => a.agent_id));
    const rootList: AgentNodeData[] = [];

    for (const a of agents) {
      if (!a.parent_id || !agentIds.has(a.parent_id)) {
        rootList.push(a);
      } else {
        const list = cMap.get(a.parent_id) || [];
        list.push(a);
        cMap.set(a.parent_id, list);
      }
    }

    const lMap = new Map<string, CommandEvent[]>();
    for (const l of logs) {
      const list = lMap.get(l.agent_id) || [];
      list.push(l);
      lMap.set(l.agent_id, list);
    }

    const iMap = new Map<string, AgentIterationEvent[]>();
    for (const it of iterations) {
      const list = iMap.get(it.agent_id) || [];
      list.push(it);
      iMap.set(it.agent_id, list);
    }

    const cost = agents.reduce((sum, a) => sum + (a.cost_usd || 0), 0);
    return { roots: rootList, childrenMap: cMap, logsByAgent: lMap, itersByAgent: iMap, totalCost: cost };
  }, [agents, logs, iterations]);

  if (agents.length === 0 && !isRunning) return null;

  const activeAgent = agents.find((a) => a.status === 'booting' || a.status === 'executing');
  const summaryLabel = isRunning
    ? activeAgent
      ? `${humanRoleName(activeAgent)} is working... (${agents.length} ${
          agents.length === 1 ? 'agent' : 'agents'
        })`
      : 'Thinking...'
    : `Thought process • ${agents.length} ${agents.length === 1 ? 'agent' : 'agents'}${
        logs.length > 0 ? `, ${logs.length} tool ${logs.length === 1 ? 'call' : 'calls'}` : ''
      }`;

  return (
    <div className="mb-3">
      <button
        type="button"
        onClick={() => setIsOpen((v) => !v)}
        className="group inline-flex items-center gap-2 rounded-xl border border-zinc-800/80 bg-[#121216] px-3 py-1.5 text-xs text-zinc-400 transition hover:border-zinc-700 hover:text-zinc-200"
      >
        {isRunning ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin text-zinc-300" />
        ) : isOpen ? (
          <ChevronDown className="h-3.5 w-3.5 text-zinc-500 group-hover:text-zinc-300" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 text-zinc-500 group-hover:text-zinc-300" />
        )}
        <span>{summaryLabel}</span>
        {durationSec !== undefined && !isRunning && (
          <span className="inline-flex items-center gap-1 font-mono text-[10.5px] text-zinc-500">
            <Clock className="h-3 w-3" />
            {formatDuration(durationSec)}
          </span>
        )}
        {totalCost > 0 && (
          <span className="font-mono text-[10.5px] text-zinc-500">
            ${totalCost.toFixed(3)}
          </span>
        )}
      </button>

      {isOpen && (
        <div className="mt-2 space-y-2">
          {roots.map((root) => (
            <AgentBranch
              key={root.agent_id}
              agent={root}
              childrenMap={childrenMap}
              logsByAgent={logsByAgent}
              itersByAgent={itersByAgent}
              depth={0}
            />
          ))}
        </div>
      )}
    </div>
  );
};
