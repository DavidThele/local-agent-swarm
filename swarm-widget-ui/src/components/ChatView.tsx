import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  FileCode2,
  FolderGit2,
  GitBranch,
  Loader2,
  Network,
  RotateCcw,
  Sparkles,
} from 'lucide-react';
import {
  AgentIterationEvent,
  AgentNodeData,
  ChatTurn,
  CommandEvent,
  HITLBlocker,
} from '../types/swarm';
import { MarkdownRenderer } from './MarkdownRenderer';
import { ThinkingTree } from './ThinkingTree';
import { HitlActionCenter } from './HitlActionCenter';

interface ChatViewProps {
  turns: ChatTurn[];
  agents: AgentNodeData[];
  logs: CommandEvent[];
  agentTurns: AgentIterationEvent[];
  blockers: HITLBlocker[];
  workspaceRoot: string;
  isAnyRunning?: boolean;
  onResolveHitl: (
    blockerId: string,
    agentId: string,
    resolution: { action: 'approve' | 'deny' | 'answer' | 'resume'; value?: string }
  ) => void;
  onInspectTurnInNodes: (turnId: string) => void;
  onOpenFeedback: () => void;
  onRetryTurn?: (turn: ChatTurn) => void;
}

const CopyButton: React.FC<{ text: string }> = ({ text }) => {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        navigator.clipboard?.writeText(text).catch(() => {});
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      }}
      className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] text-zinc-500 transition hover:bg-zinc-800/80 hover:text-zinc-200"
      title="Copy response"
    >
      {copied ? (
        <>
          <Check className="h-3 w-3 text-emerald-400" />
          <span className="text-emerald-400">Copied</span>
        </>
      ) : (
        <>
          <Copy className="h-3 w-3" />
          <span>Copy</span>
        </>
      )}
    </button>
  );
};

export const ChatView: React.FC<ChatViewProps> = ({
  turns,
  agents,
  logs,
  agentTurns,
  blockers,
  workspaceRoot,
  isAnyRunning = false,
  onResolveHitl,
  onInspectTurnInNodes,
  onOpenFeedback,
  onRetryTurn,
}) => {
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [turns.length, blockers.length]);

  if (turns.length === 0) {
    const folderName = workspaceRoot.split('/').filter(Boolean).pop() || workspaceRoot;
    return (
      <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
        <div className="max-w-md space-y-3">
          <h1 className="text-xl font-semibold tracking-tight text-zinc-100">
            What are we working on?
          </h1>
          <p className="text-sm leading-relaxed text-zinc-400">
            Chat directly with a single agent, or switch to Half or Full Swarm below when you want
            parallel workers. Drop files anywhere to attach them.
          </p>
          <div className="inline-flex items-center gap-2 rounded-full border border-zinc-800 bg-[#121216] px-3 py-1 font-mono text-[11px] text-zinc-400">
            <FolderGit2 className="h-3.5 w-3.5 text-zinc-500" />
            <span className="max-w-[260px] truncate">{folderName}</span>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto px-4 py-6">
      <div className="mx-auto w-full max-w-3xl space-y-8">
        {turns.map((turn, idx) => {
          const turnAgents = agents.filter(
            (a) => a.turn_id === turn.turn_id || (!a.turn_id && idx === 0)
          );
          const turnLogs = logs.filter(
            (l) => l.turn_id === turn.turn_id || (!l.turn_id && idx === 0)
          );
          const turnIters = agentTurns.filter(
            (it) => it.turn_id === turn.turn_id || (!it.turn_id && idx === 0)
          );
          const isRunning = turn.status === 'running';
          const turnAgentIds = new Set(turnAgents.map((a) => a.agent_id));
          const turnBlockers = blockers.filter(
            (b) => turnAgentIds.has(b.agent_id) || (isRunning && idx === turns.length - 1)
          );

          return (
            <div key={turn.turn_id} className="space-y-4">
              {/* User Message */}
              <div className="flex justify-end">
                <div className="max-w-[82%] space-y-2">
                  {turn.attachments.length > 0 && (
                    <div className="flex flex-wrap justify-end gap-1.5">
                      {turn.attachments.map((att) => (
                        <span
                          key={att}
                          title={att}
                          className="inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-[#16161C] px-2 py-0.5 font-mono text-[10.5px] text-zinc-300"
                        >
                          <FileCode2 className="h-3 w-3 text-zinc-500" />
                          <span className="max-w-[180px] truncate">
                            {att.split('/').pop() || att}
                          </span>
                        </span>
                      ))}
                    </div>
                  )}
                  <div className="rounded-2xl bg-[#1E1E24] px-4 py-2.5 text-[14px] leading-relaxed text-zinc-100 whitespace-pre-wrap">
                    {turn.user_prompt}
                  </div>
                </div>
              </div>

              {/* Assistant Response Column */}
              <div className="space-y-2">
                {/* Collapsible Thinking Tree */}
                <ThinkingTree
                  agents={turnAgents}
                  logs={turnLogs}
                  iterations={turnIters}
                  isRunning={isRunning}
                  durationSec={turn.duration_sec}
                />

                {/* Inline HITL Blockers */}
                {turnBlockers.length > 0 && (
                  <div className="my-2 space-y-2">
                    {turnBlockers.map((blk) => (
                      <HitlActionCenter
                        key={blk.blocker_id}
                        blocker={blk}
                        onResolve={onResolveHitl}
                      />
                    ))}
                  </div>
                )}

                {/* Main Response: Result above, Summary in its own box below */}
                {(() => {
                  const rawResp = turn.assistant_response || '';
                  let resultText = rawResp;
                  let summaryText = (turn.assistant_summary || '').trim();

                  // Fallback parser for older saved turns that baked "Result: ...\nSummary: ..." together
                  if (!summaryText && rawResp) {
                    const normalized = rawResp.replace(/^\[STATUS_DONE\]\s*/i, '').trim();
                    const summarySplit = normalized.match(
                      /^(?:Result:\s*)?([\s\S]*?)\n\s*Summary:\s*([\s\S]*)$/i
                    );
                    if (summarySplit) {
                      resultText = (summarySplit[1] || '').trim();
                      const candidateSummary = (summarySplit[2] || '').trim();
                      if (
                        candidateSummary &&
                        !/^no summary provided\.?$/i.test(candidateSummary)
                      ) {
                        summaryText = candidateSummary;
                      }
                    } else if (/^Result:\s*/i.test(normalized)) {
                      resultText = normalized.replace(/^Result:\s*/i, '').trim();
                    }
                  }

                  const copyPayload = summaryText
                    ? `${resultText}\n\nSummary:\n${summaryText}`
                    : resultText;

                  return (
                    <>
                      {resultText ? (
                        <div className="space-y-3 pl-0.5">
                          <MarkdownRenderer content={resultText} />

                          {summaryText && (
                            <div className="rounded-xl border border-zinc-800/80 bg-[#121216] px-4 py-3">
                              <div className="mb-1 text-[10.5px] font-semibold uppercase tracking-wider text-zinc-500">
                                Summary
                              </div>
                              <MarkdownRenderer
                                content={summaryText}
                                className="text-[13px] text-zinc-300"
                              />
                            </div>
                          )}
                        </div>
                      ) : isRunning ? (
                        <div className="flex items-center gap-2 py-1 text-xs text-zinc-500">
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          <span>Generating response...</span>
                        </div>
                      ) : null}

                      {/* Response Action Bar */}
                      {!isRunning && (resultText || turn.status === 'failed') && (() => {
                        const mainAgent = turnAgents.find(
                          (a) => a.agent_id === (turn.root_agent_id || 'main') || a.type === 'Main'
                        );
                        const isFailed = turn.status === 'failed' || mainAgent?.status === 'failed';
                        return (
                          <div className="flex flex-wrap items-center gap-1 pt-1">
                            {isFailed && onRetryTurn && (
                              <button
                                type="button"
                                disabled={isAnyRunning}
                                onClick={() => onRetryTurn(turn)}
                                className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-1 text-[11px] font-medium text-rose-300 transition hover:border-rose-500/70 hover:bg-rose-500/20 disabled:cursor-not-allowed disabled:opacity-45"
                                title="Retry this prompt"
                              >
                                <RotateCcw className="h-3 w-3" />
                                <span>Retry</span>
                              </button>
                            )}
                            {resultText && <CopyButton text={copyPayload} />}
                            <button
                              type="button"
                              onClick={() => onInspectTurnInNodes(turn.turn_id)}
                              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] text-zinc-500 transition hover:bg-zinc-800/80 hover:text-zinc-200"
                            >
                              <Network className="h-3 w-3" />
                              <span>View in Node Graph</span>
                            </button>
                            {idx === turns.length - 1 && (
                              <button
                                type="button"
                                onClick={onOpenFeedback}
                                className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] text-zinc-500 transition hover:bg-zinc-800/80 hover:text-zinc-200"
                              >
                                <Sparkles className="h-3 w-3" />
                                <span>Analyze Run</span>
                              </button>
                            )}
                            <span className="ml-auto inline-flex items-center gap-1 text-[10.5px] text-zinc-600">
                              <GitBranch className="h-3 w-3" />
                              {turn.orchestration_mode === 'quick'
                                ? 'Quick Chat'
                                : turn.orchestration_mode === 'half'
                                ? 'Half Swarm'
                                : 'Full Swarm'}
                            </span>
                          </div>
                        );
                      })()}
                    </>
                  );
                })()}
              </div>
            </div>
          );
        })}
        <div ref={bottomRef} />
      </div>
    </div>
  );
};
