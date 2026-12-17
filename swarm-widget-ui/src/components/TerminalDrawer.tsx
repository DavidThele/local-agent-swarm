import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  X,
  Terminal as TerminalIcon,
  Filter,
  AlertTriangle,
  ChevronRight,
  ChevronDown,
  CheckCircle2,
  Sparkles,
  Loader2,
  FileBarChart2,
  OctagonX,
} from 'lucide-react';
import {
  AgentNodeData,
  ANALYZER_SUBAGENT_OPTIONS,
  AnalyzerReport,
  AnalyzerSubagentKey,
  CommandEvent,
  HITLBlocker,
  RouterBackend,
} from '../types/swarm';
import { HitlActionCenter } from './HitlActionCenter';

interface TerminalDrawerProps {
  isOpen: boolean;
  isFeedbackMode: boolean;
  selectedAgent: AgentNodeData | null;
  isCancellingSelected: boolean;
  allLogs: CommandEvent[];
  activeBlockers: HITLBlocker[];
  analyzerReport: AnalyzerReport | null;
  isAnalyzing: boolean;
  analyzerError: string | null;
  feedbackText: string;
  routerBackend: RouterBackend;
  enabledSubagents: AnalyzerSubagentKey[];
  onEnabledSubagentsChange: (next: AnalyzerSubagentKey[]) => void;
  onFeedbackTextChange: (value: string) => void;
  onRunAnalyzer: (feedback: string) => void;
  onOpenAnalyzerModal: () => void;
  onCancelAgent: (agentId: string) => void;
  onClose: () => void;
  onClearAgentFilter: () => void;
  onResolveHitl: (
    blockerId: string,
    agentId: string,
    resolution: { action: 'approve' | 'deny' | 'answer' | 'resume'; value?: string }
  ) => void;
}

const KNOWN_XML_TAG_RE =
  /<\/?(?:Zsh|WriteFile|ReadFile|ListDirectory|Chrome|SearchDB|SpawnAgent|WaitForAgents|WaitForUser|MarkDone|Question|ChatTitle|HITLResolution|Summary|Result|Content|Instructions|DoD|Context|Thought|Plan|Answer|Command|Path|Query|Error|Output)\b[^>]*>/gi;

function isXmlFormattingError(log: CommandEvent): boolean {
  const combined = `${log.payload || ''}\n${log.result_output || ''}`;
  return /xml|malformed|parse error|unclosed tag|invalid syntax|failed to parse/i.test(combined);
}

function extractXmlAttributesPreview(payload: string): string {
  const attrs: string[] = [];
  const attrRe = /\b(path|file|query|id|role|mode|action|url|name)="([^"]+)"/gi;
  let match: RegExpExecArray | null;
  while ((match = attrRe.exec(payload)) !== null) {
    attrs.push(`${match[1]}=${match[2]}`);
  }
  return attrs.join(' ');
}

function stripXmlFormatting(raw: string, preserveXml: boolean): string {
  if (!raw) return '';
  if (preserveXml) return raw.trim();

  let cleaned = raw
    .replace(/\]\]\]\]><!\[CDATA\[>/g, ']]>')
    .replace(/<!\[CDATA\[/g, '')
    .replace(/\]\]>/g, '')
    .replace(
      /<\/(?:Summary|Result|Content|Instructions|DoD|Context|Thought|Plan|Answer|Command|Zsh|WriteFile|ReadFile|MarkDone|Question|SpawnAgent|WaitForAgents|SearchDB|Chrome|ListDirectory)>/gi,
      '\n'
    )
    .replace(KNOWN_XML_TAG_RE, '')
    .replace(/<\/?[A-Z][A-Za-z0-9_]*(\s+[a-zA-Z0-9_-]+="[^"]*")*\s*\/?>/g, '')
    .replace(/^\[STATUS_DONE\]\s*/i, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (!cleaned) {
    cleaned = extractXmlAttributesPreview(raw);
  }
  return cleaned;
}

function buildStepPreview(log: CommandEvent, preserveXml: boolean): string {
  const strippedPayload = stripXmlFormatting(log.payload || '', preserveXml);
  const firstLine = strippedPayload
    .split('\n')
    .map((l) => l.trim())
    .find(Boolean);
  if (firstLine) return firstLine.length > 68 ? `${firstLine.slice(0, 68)}...` : firstLine;

  const attrs = extractXmlAttributesPreview(log.payload || '');
  if (attrs) return attrs.length > 68 ? `${attrs.slice(0, 68)}...` : attrs;

  const strippedResult = stripXmlFormatting(log.result_output || '', preserveXml);
  const resLine = strippedResult
    .split('\n')
    .map((l) => l.trim())
    .find(Boolean);
  if (resLine) return resLine.length > 68 ? `${resLine.slice(0, 68)}...` : resLine;

  return log.command_type;
}

function isMarkDoneLog(log: CommandEvent): boolean {
  if (log.command_type === 'MarkDone') return true;
  if (/^\s*<MarkDone\b/i.test(log.payload || '')) return true;
  if (/^\[STATUS_DONE\]/i.test(log.result_output || '')) return true;
  return false;
}

export const TerminalDrawer: React.FC<TerminalDrawerProps> = ({
  isOpen,
  isFeedbackMode,
  selectedAgent,
  isCancellingSelected,
  allLogs,
  activeBlockers,
  analyzerReport,
  isAnalyzing,
  analyzerError,
  feedbackText,
  routerBackend,
  enabledSubagents,
  onEnabledSubagentsChange,
  onFeedbackTextChange,
  onRunAnalyzer,
  onOpenAnalyzerModal,
  onCancelAgent,
  onClose,
  onClearAgentFilter,
  onResolveHitl,
}) => {
  const [showAllLogs, setShowAllLogs] = useState(false);
  const [toggledSteps, setToggledSteps] = useState<Record<string, boolean>>({});
  const bottomRef = useRef<HTMLDivElement>(null);

  const displayedLogs = useMemo(() => {
    return selectedAgent && !showAllLogs
      ? allLogs.filter((l) => l.agent_id === selectedAgent.agent_id)
      : allLogs;
  }, [allLogs, selectedAgent, showAllLogs]);

  const finalMarkDoneId = useMemo(() => {
    for (let i = displayedLogs.length - 1; i >= 0; i--) {
      if (isMarkDoneLog(displayedLogs[i])) return displayedLogs[i].id;
    }
    return null;
  }, [displayedLogs]);

  const relevantBlockers = selectedAgent
    ? activeBlockers.filter((b) => b.agent_id === selectedAgent.agent_id)
    : activeBlockers;

  useEffect(() => {
    if (isOpen && !isFeedbackMode) {
      bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [displayedLogs.length, isOpen, isFeedbackMode]);

  if (!isOpen) return null;

  const toggleStep = (id: string, currentlyExpanded: boolean) => {
    setToggledSteps((prev) => ({ ...prev, [id]: !currentlyExpanded }));
  };

  if (isFeedbackMode) {
    return (
      <aside className="flex h-full w-[380px] shrink-0 flex-col border-l border-zinc-800/80 bg-[#0D0D11] text-zinc-200">
        <div className="flex items-center justify-between border-b border-zinc-800/80 bg-[#111116] px-4 py-3">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-zinc-300" />
            <span className="text-xs font-semibold text-zinc-100">Analyze Run &amp; Feedback</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-zinc-500 transition hover:bg-zinc-800 hover:text-zinc-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex flex-1 flex-col gap-4 overflow-y-auto p-4">
          <div className="rounded-xl border border-zinc-800/80 bg-[#131318] p-3.5">
            <p className="text-xs font-medium text-zinc-100">
              Review this session &amp; update swarm memory
            </p>
            <p className="mt-1 text-xs leading-relaxed text-zinc-400">
              Share what worked well or what you&apos;d like changed. The analyzer updates{' '}
              <span className="font-mono text-zinc-300">AGENTS.md</span> and skills automatically.
            </p>
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="swarm-feedback-input" className="text-[11px] font-medium text-zinc-400">
              Feedback (optional)
            </label>
            <textarea
              id="swarm-feedback-input"
              rows={4}
              value={feedbackText}
              onChange={(e) => onFeedbackTextChange(e.target.value)}
              disabled={isAnalyzing}
              placeholder="e.g., Prefer uv over pip, keep responses concise, or note a mistake a worker made..."
              className="w-full resize-none rounded-xl border border-zinc-800 bg-[#131318] p-3 text-xs leading-relaxed text-zinc-100 placeholder-zinc-500 focus:border-zinc-600 focus:outline-none disabled:opacity-60"
            />
          </div>

          {/* Per-Analyzer Toggle Controls */}
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-zinc-400">
                Analyzers ({enabledSubagents.length}/{ANALYZER_SUBAGENT_OPTIONS.length})
              </span>
              <div className="flex items-center gap-2 text-[10.5px]">
                <button
                  type="button"
                  disabled={isAnalyzing}
                  onClick={() =>
                    onEnabledSubagentsChange(ANALYZER_SUBAGENT_OPTIONS.map((o) => o.key))
                  }
                  className="text-zinc-500 transition hover:text-zinc-200 disabled:opacity-40"
                >
                  All
                </button>
                <span className="text-zinc-700">·</span>
                <button
                  type="button"
                  disabled={isAnalyzing}
                  onClick={() => onEnabledSubagentsChange([])}
                  className="text-zinc-500 transition hover:text-zinc-200 disabled:opacity-40"
                >
                  None
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              {ANALYZER_SUBAGENT_OPTIONS.map((opt) => {
                const enabled = enabledSubagents.includes(opt.key);
                const toggle = () => {
                  if (isAnalyzing) return;
                  if (enabled) {
                    onEnabledSubagentsChange(enabledSubagents.filter((k) => k !== opt.key));
                  } else {
                    const nextSet = new Set([...enabledSubagents, opt.key]);
                    onEnabledSubagentsChange(
                      ANALYZER_SUBAGENT_OPTIONS.map((o) => o.key).filter((k) => nextSet.has(k))
                    );
                  }
                };

                return (
                  <button
                    key={opt.key}
                    type="button"
                    disabled={isAnalyzing}
                    onClick={toggle}
                    className={`flex w-full items-start justify-between gap-2.5 rounded-xl border px-3 py-2 text-left transition disabled:cursor-not-allowed disabled:opacity-55 ${
                      enabled
                        ? 'border-zinc-700/90 bg-[#15151C] text-zinc-100'
                        : 'border-zinc-800/70 bg-[#101014] text-zinc-500 hover:border-zinc-800'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="text-[11.5px] font-medium">{opt.label}</span>
                        {opt.key === 'token_optimizer' && routerBackend === 'web' && (
                          <span className="rounded bg-zinc-800 px-1.5 py-0.2 font-mono text-[9.5px] text-zinc-400">
                            $0 Web
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-[10.5px] leading-snug text-zinc-500">
                        {opt.description}
                      </p>
                    </div>

                    <span
                      className={`mt-0.5 flex h-4 w-7 shrink-0 items-center rounded-full p-0.5 transition ${
                        enabled ? 'bg-zinc-200 justify-end' : 'bg-zinc-800 justify-start'
                      }`}
                    >
                      <span
                        className={`h-3 w-3 rounded-full transition ${
                          enabled ? 'bg-zinc-950' : 'bg-zinc-500'
                        }`}
                      />
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {analyzerError && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-950/30 px-3 py-2 text-xs text-rose-300">
              {analyzerError}
            </div>
          )}

          <button
            type="button"
            disabled={isAnalyzing}
            onClick={() => onRunAnalyzer(feedbackText)}
            className="flex h-11 shrink-0 w-full items-center justify-center gap-2 rounded-xl bg-zinc-100 px-4 text-xs font-semibold text-zinc-950 transition hover:bg-white disabled:cursor-not-allowed disabled:opacity-60"
          >
            {isAnalyzing ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>Analyzing Session...</span>
              </>
            ) : (
              <>
                <Sparkles className="h-3.5 w-3.5" />
                <span>Run Analyzer</span>
              </>
            )}
          </button>

          {analyzerReport && (
            <button
              type="button"
              onClick={onOpenAnalyzerModal}
              className="flex h-10 shrink-0 w-full items-center justify-center gap-2 rounded-xl border border-zinc-800 bg-[#131318] px-4 text-xs text-zinc-300 transition hover:border-zinc-700 hover:text-white"
            >
              <FileBarChart2 className="h-3.5 w-3.5 text-emerald-400" />
              <span>View Last Report ({analyzerReport.efficiency_score})</span>
            </button>
          )}
        </div>
      </aside>
    );
  }

  return (
    <aside className="flex h-full w-[380px] shrink-0 flex-col border-l border-zinc-800/80 bg-[#0D0D11] text-zinc-200">
      <div className="flex items-center justify-between border-b border-zinc-800/80 bg-[#111116] px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          <TerminalIcon className="h-4 w-4 shrink-0 text-zinc-400" />
          <span className="truncate text-xs font-semibold text-zinc-100">
            {selectedAgent && !showAllLogs ? selectedAgent.agent_id : 'Activity Inspector'}
          </span>
          <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
            {displayedLogs.length}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {selectedAgent && (
            <button
              type="button"
              onClick={() => {
                setShowAllLogs(!showAllLogs);
                if (!showAllLogs) onClearAgentFilter();
              }}
              className="flex items-center gap-1 rounded-lg border border-zinc-800 bg-[#16161C] px-2 py-1 text-[10.5px] text-zinc-400 hover:text-zinc-200"
            >
              <Filter className="h-3 w-3" />
              {showAllLogs ? 'All' : 'Agent'}
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-zinc-500 transition hover:bg-zinc-800 hover:text-zinc-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {selectedAgent &&
        selectedAgent.status !== 'completed' &&
        selectedAgent.status !== 'failed' && (
          <div className="flex items-center justify-between gap-2 border-b border-zinc-800/80 bg-rose-950/20 px-4 py-2">
            <span className="truncate text-[11px] text-zinc-400">
              {selectedAgent.type === 'Main'
                ? 'Stopping stops the entire run'
                : 'Stops this agent and its children'}
            </span>
            <button
              type="button"
              disabled={isCancellingSelected}
              onClick={() => onCancelAgent(selectedAgent.agent_id)}
              className="flex shrink-0 items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-950/40 px-2.5 py-1 text-[11px] font-medium text-rose-300 transition hover:border-rose-500/70 disabled:opacity-50"
            >
              <OctagonX className="h-3 w-3" />
              <span>{isCancellingSelected ? 'Stopping...' : 'Stop'}</span>
            </button>
          </div>
        )}

      {relevantBlockers.length > 0 && (
        <div className="space-y-2 p-3 pb-0">
          {relevantBlockers.map((blk) => (
            <HitlActionCenter key={blk.blocker_id} blocker={blk} onResolve={onResolveHitl} />
          ))}
        </div>
      )}

      {selectedAgent?.status === 'failed' && selectedAgent.error_line && (
        <div className="mx-3 mt-2.5 rounded-xl border border-rose-500/40 bg-rose-950/20 p-3 text-xs">
          <div className="mb-1 flex items-center gap-1.5 font-semibold text-rose-300">
            <AlertTriangle className="h-3.5 w-3.5" />
            <span>Error</span>
          </div>
          <div className="break-all rounded-lg bg-[#0B0B0E] p-2 font-mono text-[11px] text-zinc-300">
            {selectedAgent.error_line}
          </div>
        </div>
      )}

      <div className="flex-1 space-y-1.5 overflow-y-auto p-3 font-mono text-xs">
        {displayedLogs.length === 0 ? (
          <div className="flex h-32 items-center justify-center font-sans text-xs text-zinc-500">
            No tool calls logged yet.
          </div>
        ) : (
          displayedLogs.map((log) => {
            const isFinalDone = log.id === finalMarkDoneId;
            const isDone = isMarkDoneLog(log);
            const preserveXml = Boolean(log.is_error && isXmlFormattingError(log));
            const defaultExpanded = Boolean(log.is_error || isFinalDone);
            const isExpanded =
              toggledSteps[log.id] !== undefined ? toggledSteps[log.id] : defaultExpanded;

            const preview = buildStepPreview(log, preserveXml);
            const formattedPayload = stripXmlFormatting(log.payload || '', preserveXml);
            const formattedResult = stripXmlFormatting(log.result_output || '', preserveXml);

            const containerClass = log.is_error
              ? 'border-rose-500/40 bg-rose-950/15'
              : isFinalDone
              ? 'border-emerald-500/40 bg-emerald-950/15'
              : 'border-zinc-800/80 bg-[#131318]';

            return (
              <div key={log.id} className={`rounded-xl border transition-colors ${containerClass}`}>
                <button
                  type="button"
                  onClick={() => toggleStep(log.id, isExpanded)}
                  className="flex w-full items-center gap-2 px-2.5 py-2 text-left hover:bg-white/[0.02]"
                >
                  <span className="shrink-0 text-zinc-500">
                    {isExpanded ? (
                      <ChevronDown className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5" />
                    )}
                  </span>

                  {isFinalDone ? (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                  ) : log.is_error ? (
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                  ) : null}

                  <span
                    className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                      isFinalDone
                        ? 'bg-emerald-500/15 text-emerald-300'
                        : log.is_error
                        ? 'bg-rose-500/15 text-rose-300'
                        : 'bg-zinc-800 text-zinc-300'
                    }`}
                  >
                    {isDone ? 'Result' : log.command_type}
                  </span>

                  {(!selectedAgent || showAllLogs) && (
                    <span className="shrink-0 text-[10px] text-zinc-500">{log.agent_id}</span>
                  )}

                  <span className="min-w-0 flex-1 truncate text-[11px] text-zinc-400">
                    {preview}
                  </span>

                  <span className="shrink-0 text-[10px] text-zinc-600">{log.timestamp}</span>
                </button>

                {isExpanded && (
                  <div className="border-t border-zinc-800/70 px-2.5 pb-2.5 pt-2">
                    {formattedPayload && (
                      <pre className="max-h-56 overflow-auto whitespace-pre-wrap rounded-lg bg-[#0B0B0E] p-2 text-[11px] leading-relaxed text-zinc-200">
                        {formattedPayload}
                      </pre>
                    )}

                    {formattedResult && formattedResult !== formattedPayload && (
                      <pre
                        className={`mt-1.5 max-h-56 overflow-auto whitespace-pre-wrap border-l-2 pl-2 text-[11px] leading-relaxed ${
                          log.is_error
                            ? 'border-rose-500/60 text-rose-300'
                            : isFinalDone
                            ? 'border-emerald-500/60 text-emerald-200'
                            : 'border-zinc-700 text-zinc-400'
                        }`}
                      >
                        {formattedResult}
                      </pre>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
        <div ref={bottomRef} />
      </div>
    </aside>
  );
};
