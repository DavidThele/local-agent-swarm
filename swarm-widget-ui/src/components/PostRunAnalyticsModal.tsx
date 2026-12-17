import React, { useState } from 'react';
import {
  X,
  ChevronDown,
  ChevronRight,
  FileText,
  Sparkles,
  Sliders,
  Layers,
  Scale,
} from 'lucide-react';
import { AgentAnalyticsSlice, AnalyzerReport } from '../types/swarm';
import { formatDuration } from '../utils/formatDuration';

interface PostRunAnalyticsModalProps {
  report: AnalyzerReport | null;
  onClose: () => void;
}

const SLICE_COLORS = [
  '#e4e4e7', // zinc-200
  '#38bdf8', // sky-400
  '#34d399', // emerald-400
  '#fbbf24', // amber-400
  '#a78bfa', // violet-400
  '#fb7185', // rose-400
  '#2dd4bf', // teal-400
  '#94a3b8', // slate-400
];

function formatCompactTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(Math.round(n));
}

function formatSubagentLabel(name: string): string {
  return name
    .split('_')
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : ''))
    .join(' ');
}

interface DonutSlice {
  label: string;
  value: number;
  color: string;
}

interface AnalyticsDonutProps {
  title: string;
  totalLabel: string;
  emptyLabel: string;
  slices: DonutSlice[];
  formatValue: (v: number) => string;
}

const AnalyticsDonut: React.FC<AnalyticsDonutProps> = ({
  title,
  totalLabel,
  emptyLabel,
  slices,
  formatValue,
}) => {
  const nonZero = slices.filter((s) => s.value > 0);
  const total = nonZero.reduce((sum, s) => sum + s.value, 0);

  const radius = 34;
  const circumference = 2 * Math.PI * radius;
  let cumulativeFraction = 0;

  return (
    <div className="flex flex-col rounded-xl border border-zinc-800/80 bg-[#0D0D11] p-3">
      <span className="text-[10.5px] font-medium uppercase tracking-wide text-zinc-500">
        {title}
      </span>

      <div className="my-2.5 flex items-center justify-center">
        <div className="relative h-24 w-24">
          <svg viewBox="0 0 90 90" className="h-full w-full -rotate-90">
            <circle
              cx="45"
              cy="45"
              r={radius}
              fill="transparent"
              stroke="#1f1f26"
              strokeWidth="10"
            />
            {total > 0 &&
              nonZero.map((slice, idx) => {
                const fraction = slice.value / total;
                const dash = fraction * circumference;
                const offset = -cumulativeFraction * circumference;
                cumulativeFraction += fraction;
                return (
                  <circle
                    key={`${slice.label}_${idx}`}
                    cx="45"
                    cy="45"
                    r={radius}
                    fill="transparent"
                    stroke={slice.color}
                    strokeWidth="10"
                    strokeDasharray={`${dash} ${circumference - dash}`}
                    strokeDashoffset={offset}
                  />
                );
              })}
          </svg>
          <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
            <span className="font-mono text-xs font-semibold text-zinc-100">
              {total > 0 ? totalLabel : emptyLabel}
            </span>
          </div>
        </div>
      </div>

      {nonZero.length === 0 ? (
        <p className="text-center text-[11px] text-zinc-500">{emptyLabel}</p>
      ) : (
        <div className="space-y-1">
          {nonZero.slice(0, 5).map((slice, idx) => {
            const pct = total > 0 ? Math.round((slice.value / total) * 100) : 0;
            return (
              <div
                key={`${slice.label}_${idx}`}
                className="flex items-center justify-between gap-2 text-[11px]"
              >
                <div className="flex min-w-0 items-center gap-1.5">
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ backgroundColor: slice.color }}
                  />
                  <span className="truncate font-mono text-zinc-300">{slice.label}</span>
                </div>
                <span className="shrink-0 font-mono text-[10.5px] text-zinc-400">
                  {formatValue(slice.value)} ({pct}%)
                </span>
              </div>
            );
          })}
          {nonZero.length > 5 && (
            <p className="pt-0.5 text-[10px] text-zinc-500">
              +{nonZero.length - 5} more agents
            </p>
          )}
        </div>
      )}
    </div>
  );
};

export const PostRunAnalyticsModal: React.FC<PostRunAnalyticsModalProps> = ({
  report,
  onClose,
}) => {
  const [expandedModIndices, setExpandedModIndices] = useState<Set<number>>(new Set());
  const [showSubagentReports, setShowSubagentReports] = useState(false);
  const [expandedSubagents, setExpandedSubagents] = useState<Set<string>>(new Set());

  if (!report) return null;

  const toggleMod = (idx: number) => {
    setExpandedModIndices((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
  };

  const toggleSubagent = (agent: string) => {
    setExpandedSubagents((prev) => {
      const next = new Set(prev);
      if (next.has(agent)) next.delete(agent);
      else next.add(agent);
      return next;
    });
  };

  const bottleneckLines = (report.bottlenecks || '')
    .split('\n')
    .map((line) => line.replace(/^[-*•]\s*/, '').trim())
    .filter(Boolean);

  const decisionLines = (report.decisions || '')
    .split('\n')
    .map((line) => line.replace(/^[-*•]\s*/, '').trim())
    .filter(Boolean);

  const byAgent: AgentAnalyticsSlice[] = report.analytics?.by_agent || [];
  const totals = report.analytics?.totals;
  const subagentReports = report.subagent_reports || [];

  const costSlices: DonutSlice[] = byAgent.map((a, idx) => ({
    label: a.agent_id,
    value: a.cost_usd,
    color: SLICE_COLORS[idx % SLICE_COLORS.length],
  }));

  const tokenSlices: DonutSlice[] = byAgent.map((a, idx) => ({
    label: a.agent_id,
    value: a.total_tokens,
    color: SLICE_COLORS[idx % SLICE_COLORS.length],
  }));

  const thinkingSlices: DonutSlice[] = byAgent.map((a, idx) => ({
    label: a.agent_id,
    value: a.thinking_sec,
    color: SLICE_COLORS[idx % SLICE_COLORS.length],
  }));

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="flex max-h-[88vh] w-full max-w-3xl flex-col rounded-2xl border border-zinc-800 bg-[#121216] text-zinc-100 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-zinc-800/80 px-5 py-4">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold text-white">Run Analysis Report</h2>
              {report.router_backend && (
                <span className="rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 font-mono text-[10px] uppercase text-zinc-400">
                  {report.router_backend}
                </span>
              )}
            </div>
            <p className="mt-0.5 font-mono text-[11px] text-zinc-500">
              {report.chat_id} • Analyzer: ${report.cost_usd.toFixed(4)} • {formatDuration(report.duration_sec)}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-zinc-500 transition hover:bg-zinc-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          {report.user_feedback && (
            <div className="rounded-xl border border-zinc-800/80 bg-[#0D0D11] px-3.5 py-2.5">
              <span className="text-[10.5px] font-medium uppercase tracking-wide text-zinc-500">
                Your Feedback
              </span>
              <p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed text-zinc-300">
                {report.user_feedback}
              </p>
            </div>
          )}

          {/* Session Analytics Pie Charts */}
          {byAgent.length > 0 && totals && (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              <AnalyticsDonut
                title="Cost Breakdown"
                totalLabel={`$${totals.cost_usd.toFixed(3)}`}
                emptyLabel={report.router_backend === 'web' ? '$0 (Web)' : '$0.00'}
                slices={costSlices}
                formatValue={(v) => `$${v.toFixed(3)}`}
              />
              <AnalyticsDonut
                title="Tokens Used"
                totalLabel={formatCompactTokens(totals.total_tokens)}
                emptyLabel="0 tok"
                slices={tokenSlices}
                formatValue={(v) => formatCompactTokens(v)}
              />
              <AnalyticsDonut
                title="Thinking Time"
                totalLabel={formatDuration(totals.thinking_sec)}
                emptyLabel="0.0s"
                slices={thinkingSlices}
                formatValue={(v) => formatDuration(v)}
              />
            </div>
          )}

          <div className="grid grid-cols-3 gap-3">
            <div className="flex flex-col items-center justify-center rounded-xl border border-zinc-800/80 bg-[#0D0D11] p-3.5">
              <span className="text-[10.5px] font-medium uppercase tracking-wide text-zinc-500">
                Efficiency
              </span>
              <span className="mt-1 font-mono text-2xl font-bold text-white">
                {report.efficiency_score || 'N/A'}
              </span>
            </div>

            <div className="col-span-2 rounded-xl border border-zinc-800/80 bg-[#0D0D11] p-3.5">
              <span className="text-[10.5px] font-medium uppercase tracking-wide text-zinc-500">
                Bottlenecks
              </span>
              {bottleneckLines.length > 1 ? (
                <ul className="mt-1.5 space-y-1 text-xs leading-relaxed text-zinc-300">
                  {bottleneckLines.map((line, idx) => (
                    <li key={idx} className="flex items-start gap-1.5">
                      <span className="text-zinc-500">•</span>
                      <span>{line}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-1.5 whitespace-pre-wrap text-xs leading-relaxed text-zinc-300">
                  {report.bottlenecks || 'No major bottlenecks detected.'}
                </p>
              )}
            </div>
          </div>

          <div className="rounded-xl border border-zinc-800/80 bg-[#0D0D11] p-3.5">
            <span className="text-[10.5px] font-medium uppercase tracking-wide text-zinc-500">
              Recommendations
            </span>
            <p className="mt-1.5 whitespace-pre-wrap text-xs leading-relaxed text-zinc-300">
              {report.recommendations || 'None.'}
            </p>
          </div>

          {/* Orchestrator Accept / Reject Decisions */}
          {decisionLines.length > 0 && (
            <div className="rounded-xl border border-zinc-800/80 bg-[#0D0D11] p-3.5">
              <div className="flex items-center gap-1.5 text-[10.5px] font-medium uppercase tracking-wide text-zinc-500">
                <Scale className="h-3.5 w-3.5" />
                <span>Orchestrator Decisions</span>
              </div>
              <ul className="mt-2 space-y-1.5 text-xs leading-relaxed text-zinc-300">
                {decisionLines.map((line, idx) => {
                  const isAccepted = /^accepted\b/i.test(line);
                  const isRejected = /^rejected\b/i.test(line);
                  return (
                    <li key={idx} className="flex items-start gap-1.5">
                      <span
                        className={`mt-1 h-1.5 w-1.5 shrink-0 rounded-full ${
                          isAccepted
                            ? 'bg-emerald-400'
                            : isRejected
                            ? 'bg-zinc-500'
                            : 'bg-zinc-400'
                        }`}
                      />
                      <span>{line}</span>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {/* Applied Modifications */}
          <div className="space-y-2">
            <span className="text-[10.5px] font-medium uppercase tracking-wide text-zinc-500">
              Applied Memory, Prompt &amp; Skill Updates ({report.modifications.length})
            </span>

            {report.modifications.length === 0 ? (
              <div className="rounded-xl border border-zinc-800/70 bg-[#0D0D11] px-3.5 py-3 text-xs text-zinc-500">
                No changes were written to AGENTS.md, role prompts, or skills.
              </div>
            ) : (
              report.modifications.map((mod, idx) => {
                const isExpanded = expandedModIndices.has(idx);
                const badgeLabel =
                  mod.type === 'UpsertSkill'
                    ? 'Skill'
                    : mod.type === 'UpdateRolePrompt'
                    ? 'Prompt'
                    : 'Memory';
                return (
                  <div
                    key={`${mod.target_file}_${idx}`}
                    className="rounded-xl border border-zinc-800/80 bg-[#0D0D11] p-3"
                  >
                    <button
                      type="button"
                      onClick={() => toggleMod(idx)}
                      className="flex w-full items-start justify-between gap-2 text-left"
                    >
                      <div className="flex items-start gap-2">
                        {mod.type === 'UpsertSkill' ? (
                          <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-300" />
                        ) : mod.type === 'UpdateRolePrompt' ? (
                          <Sliders className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-300" />
                        ) : (
                          <FileText className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-400" />
                        )}
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-xs font-semibold text-zinc-200">
                              {mod.target_file}
                            </span>
                            <span className="rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 font-mono text-[9.5px] uppercase text-zinc-400">
                              {badgeLabel}
                            </span>
                          </div>
                          <p className="mt-0.5 text-xs text-zinc-400">{mod.summary}</p>
                        </div>
                      </div>
                      <span className="mt-0.5 text-zinc-500">
                        {isExpanded ? (
                          <ChevronDown className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronRight className="h-3.5 w-3.5" />
                        )}
                      </span>
                    </button>

                    {isExpanded && mod.content && (
                      <pre className="mt-2.5 max-h-56 overflow-auto whitespace-pre-wrap rounded-lg border border-zinc-900 bg-[#09090C] p-2.5 font-mono text-[11px] text-zinc-300">
                        {mod.content}
                      </pre>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {/* Collapsible Subagent Reports */}
          {subagentReports.length > 0 && (
            <div className="rounded-xl border border-zinc-800/80 bg-[#0D0D11]">
              <button
                type="button"
                onClick={() => setShowSubagentReports((v) => !v)}
                className="flex w-full items-center justify-between px-3.5 py-2.5 text-left transition hover:bg-white/[0.02]"
              >
                <div className="flex items-center gap-2">
                  <Layers className="h-3.5 w-3.5 text-zinc-400" />
                  <span className="text-[11px] font-medium uppercase tracking-wide text-zinc-400">
                    Specialist Subagent Reports ({subagentReports.length})
                  </span>
                </div>
                {showSubagentReports ? (
                  <ChevronDown className="h-3.5 w-3.5 text-zinc-500" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5 text-zinc-500" />
                )}
              </button>

              {showSubagentReports && (
                <div className="space-y-2 border-t border-zinc-800/80 p-3">
                  {subagentReports.map((sub) => {
                    const isOpen = expandedSubagents.has(sub.agent);
                    return (
                      <div
                        key={sub.agent}
                        className="rounded-lg border border-zinc-800/70 bg-[#121216]"
                      >
                        <button
                          type="button"
                          onClick={() => toggleSubagent(sub.agent)}
                          className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left"
                        >
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-medium text-zinc-200">
                              {formatSubagentLabel(sub.agent)}
                            </span>
                            <span
                              className={`rounded px-1.5 py-0.5 font-mono text-[9.5px] uppercase ${
                                sub.status === 'failed'
                                  ? 'bg-rose-500/15 text-rose-300'
                                  : 'bg-zinc-800 text-zinc-400'
                              }`}
                            >
                              {sub.status}
                            </span>
                          </div>
                          <div className="flex items-center gap-2">
                            {sub.cost_usd > 0 && (
                              <span className="font-mono text-[10px] text-zinc-500">
                                ${sub.cost_usd.toFixed(4)}
                              </span>
                            )}
                            {isOpen ? (
                              <ChevronDown className="h-3.5 w-3.5 text-zinc-500" />
                            ) : (
                              <ChevronRight className="h-3.5 w-3.5 text-zinc-500" />
                            )}
                          </div>
                        </button>

                        {isOpen && (
                          <div className="space-y-2 border-t border-zinc-800/70 px-3 py-2.5 text-xs">
                            {sub.findings && (
                              <div>
                                <div className="text-[10px] font-medium uppercase tracking-wide text-zinc-500">
                                  Findings
                                </div>
                                <p className="mt-0.5 whitespace-pre-wrap leading-relaxed text-zinc-300">
                                  {sub.findings}
                                </p>
                              </div>
                            )}
                            {sub.proposals && (
                              <div>
                                <div className="text-[10px] font-medium uppercase tracking-wide text-zinc-500">
                                  Proposals
                                </div>
                                <p className="mt-0.5 whitespace-pre-wrap leading-relaxed text-zinc-300">
                                  {sub.proposals}
                                </p>
                              </div>
                            )}
                            {sub.rationale && (
                              <div>
                                <div className="text-[10px] font-medium uppercase tracking-wide text-zinc-500">
                                  Rationale
                                </div>
                                <p className="mt-0.5 whitespace-pre-wrap leading-relaxed text-zinc-400">
                                  {sub.rationale}
                                </p>
                              </div>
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
      </div>
    </div>
  );
};
