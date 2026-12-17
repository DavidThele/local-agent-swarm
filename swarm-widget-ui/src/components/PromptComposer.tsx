import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  Brain,
  ChevronDown,
  Cloud,
  Cpu,
  FileCode2,
  GitBranch,
  Globe,
  Layers,
  MessageSquare,
  Paperclip,
  SlidersHorizontal,
  Square,
  X,
} from 'lucide-react';
import {
  AgentModelsConfig,
  AVAILABLE_THINKING_LEVELS,
  ModelOption,
  OrchestrationMode,
  RouterBackend,
  ThinkingLevel,
  ThinkingLevelsConfig,
} from '../types/swarm';
import { swarmBridge } from '../services/swarmBridge';

interface PromptComposerProps {
  promptText: string;
  onPromptTextChange: (val: string) => void;
  attachments: string[];
  onAddAttachments: (files: string[]) => void;
  onRemoveAttachment: (file: string) => void;
  orchestrationMode: OrchestrationMode;
  onOrchestrationModeChange: (mode: OrchestrationMode) => void;
  routerBackend: RouterBackend;
  onRouterBackendChange: (backend: RouterBackend) => void;
  thinkingLevels: ThinkingLevelsConfig;
  onThinkingLevelsChange: (next: ThinkingLevelsConfig) => void;
  agentModels: AgentModelsConfig;
  onAgentModelsChange: (next: AgentModelsConfig) => void;
  availableModels: ModelOption[];
  workspaceRoot: string;
  isRunning: boolean;
  onSubmit: () => void;
  onStop?: () => void;
  placeholder?: string;
}

const MODE_OPTIONS: Array<{
  id: OrchestrationMode;
  label: string;
  shortDesc: string;
  icon: React.FC<{ className?: string }>;
}> = [
  {
    id: 'quick',
    label: 'Quick Chat',
    shortDesc: 'Single agent with tools & optional workers',
    icon: MessageSquare,
  },
  {
    id: 'half',
    label: 'Half Swarm',
    shortDesc: 'Main orchestrator delegating directly to workers',
    icon: GitBranch,
  },
  {
    id: 'full',
    label: 'Full Swarm',
    shortDesc: 'Main orchestrator, sub-orchestrators & workers',
    icon: Layers,
  },
];

const AGENT_THINKING_ROWS: Array<{
  key: keyof ThinkingLevelsConfig;
  label: string;
  hint: string;
}> = [
  { key: 'quick_chat', label: 'Quick Chat', hint: 'Single conversational agent' },
  { key: 'main_orchestrator', label: 'Main Orchestrator', hint: 'Top-level planner' },
  { key: 'sub_orchestrator', label: 'Sub-Orchestrator', hint: 'Mid-level manager' },
  { key: 'worker', label: 'Worker', hint: 'Execution & coding layer' },
];

export const PromptComposer: React.FC<PromptComposerProps> = ({
  promptText,
  onPromptTextChange,
  attachments,
  onAddAttachments,
  onRemoveAttachment,
  orchestrationMode,
  onOrchestrationModeChange,
  routerBackend,
  onRouterBackendChange,
  thinkingLevels,
  onThinkingLevelsChange,
  agentModels,
  onAgentModelsChange,
  availableModels,
  workspaceRoot,
  isRunning,
  onSubmit,
  onStop,
  placeholder = 'Message your agent... (type @ to attach files, or drop files anywhere)',
}) => {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [showModeMenu, setShowModeMenu] = useState(false);
  const [showThinkingMenu, setShowThinkingMenu] = useState(false);
  const [showModelsMenu, setShowModelsMenu] = useState(false);

  // @ file mention autocomplete
  const [mentionRange, setMentionRange] = useState<{
    start: number;
    end: number;
    query: string;
  } | null>(null);
  const [mentionSuggestions, setMentionSuggestions] = useState<string[]>([]);
  const [mentionActiveIdx, setMentionActiveIdx] = useState(0);

  // Auto-resize textarea height
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [promptText]);

  // Query workspace files for @mentions
  useEffect(() => {
    if (!mentionRange) {
      setMentionSuggestions([]);
      setMentionActiveIdx(0);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      swarmBridge
        .listWorkspaceFiles(mentionRange.query)
        .then((files) => {
          if (cancelled) return;
          setMentionSuggestions(files.filter((f) => !attachments.includes(f)));
          setMentionActiveIdx(0);
        })
        .catch(() => {
          if (!cancelled) setMentionSuggestions([]);
        });
    }, 60);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [mentionRange, attachments, workspaceRoot]);

  const detectMentionAtCursor = (text: string, cursorPos: number | null) => {
    if (cursorPos === null) {
      setMentionRange(null);
      return;
    }
    const beforeCursor = text.slice(0, cursorPos);
    const match = beforeCursor.match(/(?:^|\s)@([^\s]*)$/);
    if (!match) {
      setMentionRange(null);
      return;
    }
    const query = match[1];
    setMentionRange({ start: cursorPos - query.length - 1, end: cursorPos, query });
  };

  const handleSelectMention = (filePath: string) => {
    if (!mentionRange) return;
    const before = promptText.slice(0, mentionRange.start);
    const after = promptText.slice(mentionRange.end);
    const joined =
      before.endsWith(' ') && after.startsWith(' ')
        ? before + after.slice(1)
        : (before + after).replace(/^\s+/, '');
    onPromptTextChange(joined);
    onAddAttachments([filePath]);
    setMentionRange(null);
    setMentionSuggestions([]);
    const nextCaret = Math.min(mentionRange.start, joined.length);
    window.requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(nextCaret, nextCaret);
    });
  };

  const handlePickFiles = async () => {
    try {
      const res = await swarmBridge.pickFiles();
      if (!res.cancelled && res.files.length > 0) {
        onAddAttachments(res.files);
      }
    } catch (err) {
      console.error('File picker failed:', err);
    }
  };

  const activeModeObj = MODE_OPTIONS.find((m) => m.id === orchestrationMode) || MODE_OPTIONS[0];
  const ActiveModeIcon = activeModeObj.icon;

  const activeThinkingSummary =
    orchestrationMode === 'quick'
      ? thinkingLevels.quick_chat
      : orchestrationMode === 'half'
      ? `${thinkingLevels.main_orchestrator} / ${thinkingLevels.worker}`
      : `${thinkingLevels.main_orchestrator} / ${thinkingLevels.sub_orchestrator} / ${thinkingLevels.worker}`;

  const shortModelName = (modelId: string) => {
    const found = availableModels.find((m) => m.id === modelId);
    return found ? found.short_label : modelId.replace(/^gemini-/, '');
  };

  const activeModelIds =
    orchestrationMode === 'quick'
      ? [agentModels.quick_chat]
      : orchestrationMode === 'half'
      ? [agentModels.main_orchestrator, agentModels.worker]
      : [agentModels.main_orchestrator, agentModels.sub_orchestrator, agentModels.worker];

  const uniqueActiveModels = Array.from(new Set(activeModelIds));
  const activeModelsSummary =
    uniqueActiveModels.length === 1
      ? shortModelName(uniqueActiveModels[0])
      : activeModelIds.map(shortModelName).join(' / ');

  return (
    <div className="relative mx-auto w-full max-w-3xl px-4 pb-4 pt-2">
      {/* @ File Autocomplete Popover */}
      {mentionRange && (
        <div className="absolute bottom-full left-4 right-4 z-40 mb-2 max-h-56 overflow-y-auto rounded-xl border border-zinc-800 bg-[#141418] p-1.5 shadow-2xl">
          <div className="flex items-center justify-between px-2.5 py-1 text-[11px] text-zinc-500">
            <span>Attach workspace file</span>
            <span className="font-mono text-[10px]">↑↓ • ↵ select • esc</span>
          </div>
          {mentionSuggestions.length === 0 ? (
            <div className="px-2.5 py-2 text-xs text-zinc-500">
              No matching files for &ldquo;@{mentionRange.query}&rdquo;
            </div>
          ) : (
            mentionSuggestions.map((filePath, idx) => (
              <button
                key={filePath}
                type="button"
                onMouseDown={(ev) => {
                  ev.preventDefault();
                  handleSelectMention(filePath);
                }}
                onMouseEnter={() => setMentionActiveIdx(idx)}
                className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left font-mono text-[11.5px] transition ${
                  idx === mentionActiveIdx
                    ? 'bg-zinc-800 text-white'
                    : 'text-zinc-300 hover:bg-zinc-800/60'
                }`}
              >
                <FileCode2 className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                <span className="truncate">{filePath}</span>
              </button>
            ))
          )}
        </div>
      )}

      {/* Rounded-Rectangle Composer Shell */}
      <div className="rounded-2xl border border-zinc-800/90 bg-[#141418] shadow-[0_8px_30px_rgba(0,0,0,0.45)] transition-colors focus-within:border-zinc-700">
        {/* Attached File Chips */}
        {attachments.length > 0 && (
          <div className="flex flex-wrap gap-1.5 px-3.5 pt-3">
            {attachments.map((item) => {
              const displayName = item.split('/').pop() || item;
              return (
                <span
                  key={item}
                  title={item}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-[#1C1C22] px-2.5 py-1 font-mono text-[11px] text-zinc-300"
                >
                  <FileCode2 className="h-3 w-3 shrink-0 text-zinc-500" />
                  <span className="max-w-[200px] truncate">{displayName}</span>
                  <button
                    type="button"
                    onClick={() => onRemoveAttachment(item)}
                    className="rounded p-0.5 text-zinc-500 transition hover:bg-zinc-700 hover:text-zinc-100"
                    aria-label={`Remove ${displayName}`}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              );
            })}
          </div>
        )}

        {/* Auto-Growing Textarea */}
        <textarea
          ref={textareaRef}
          rows={1}
          value={promptText}
          onChange={(e) => {
            const val = e.target.value;
            onPromptTextChange(val);
            detectMentionAtCursor(val, e.target.selectionStart);
          }}
          onClick={(e) => detectMentionAtCursor(e.currentTarget.value, e.currentTarget.selectionStart)}
          onKeyUp={(e) => {
            if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) {
              detectMentionAtCursor(e.currentTarget.value, e.currentTarget.selectionStart);
            }
          }}
          onKeyDown={(e) => {
            if (mentionRange) {
              if (e.key === 'Escape') {
                e.preventDefault();
                setMentionRange(null);
                setMentionSuggestions([]);
                return;
              }
              if (mentionSuggestions.length > 0) {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setMentionActiveIdx((i) => (i + 1) % mentionSuggestions.length);
                  return;
                }
                if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setMentionActiveIdx(
                    (i) => (i - 1 + mentionSuggestions.length) % mentionSuggestions.length
                  );
                  return;
                }
                if (e.key === 'Enter' || e.key === 'Tab') {
                  e.preventDefault();
                  const chosen = mentionSuggestions[mentionActiveIdx];
                  if (chosen) handleSelectMention(chosen);
                  return;
                }
              }
            }

            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              if (promptText.trim() && !isRunning) {
                onSubmit();
              }
            }
          }}
          onBlur={() => {
            window.setTimeout(() => setMentionRange(null), 120);
          }}
          placeholder={placeholder}
          className="w-full resize-none bg-transparent px-4 pb-2 pt-3.5 text-[14px] leading-relaxed text-zinc-100 placeholder-zinc-500 focus:outline-none"
        />

        {/* Bottom Controls Toolbar */}
        <div className="flex items-center justify-between gap-2 px-3 pb-2.5 pt-1">
          <div className="flex flex-wrap items-center gap-1.5">
            {/* Attach Button */}
            <button
              type="button"
              onClick={handlePickFiles}
              title="Attach files"
              className="flex h-8 w-8 items-center justify-center rounded-lg text-zinc-400 transition hover:bg-zinc-800/80 hover:text-zinc-100"
            >
              <Paperclip className="h-4 w-4" />
            </button>

            {/* Orchestration Mode Dropdown */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setShowModeMenu((v) => !v);
                  setShowThinkingMenu(false);
                  setShowModelsMenu(false);
                }}
                className="flex h-8 items-center gap-1.5 rounded-lg border border-zinc-800/90 bg-[#1A1A20] px-2.5 text-xs font-medium text-zinc-200 transition hover:border-zinc-700 hover:bg-zinc-800/80"
              >
                <ActiveModeIcon className="h-3.5 w-3.5 text-zinc-400" />
                <span>{activeModeObj.label}</span>
                <ChevronDown className="h-3 w-3 text-zinc-500" />
              </button>

              {showModeMenu && (
                <>
                  <div
                    className="fixed inset-0 z-30"
                    onClick={() => setShowModeMenu(false)}
                  />
                  <div className="absolute bottom-full left-0 z-40 mb-2 w-72 rounded-xl border border-zinc-800 bg-[#141418] p-1.5 shadow-2xl">
                    <div className="px-2.5 py-1 text-[10px] font-medium uppercase tracking-wider text-zinc-500">
                      Orchestration Mode
                    </div>
                    {MODE_OPTIONS.map((opt) => {
                      const Icon = opt.icon;
                      const selected = opt.id === orchestrationMode;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => {
                            onOrchestrationModeChange(opt.id);
                            setShowModeMenu(false);
                          }}
                          className={`flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition ${
                            selected
                              ? 'bg-zinc-800/90 text-white'
                              : 'text-zinc-300 hover:bg-zinc-800/50'
                          }`}
                        >
                          <Icon
                            className={`mt-0.5 h-4 w-4 shrink-0 ${
                              selected ? 'text-white' : 'text-zinc-500'
                            }`}
                          />
                          <div>
                            <div className="text-xs font-medium">{opt.label}</div>
                            <div className="mt-0.5 text-[11px] leading-snug text-zinc-500">
                              {opt.shortDesc}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
            </div>

            {/* Agent Models Popover */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setShowModelsMenu((v) => !v);
                  setShowModeMenu(false);
                  setShowThinkingMenu(false);
                }}
                title="Customize model per agent type"
                className="flex h-8 items-center gap-1.5 rounded-lg border border-zinc-800/90 bg-[#1A1A20] px-2.5 text-xs text-zinc-300 transition hover:border-zinc-700 hover:bg-zinc-800/80"
              >
                <Cpu className="h-3.5 w-3.5 text-zinc-400" />
                <span className="max-w-[150px] truncate font-medium text-zinc-200">
                  {activeModelsSummary}
                </span>
                <ChevronDown className="h-3 w-3 text-zinc-500" />
              </button>

              {showModelsMenu && (
                <>
                  <div
                    className="fixed inset-0 z-30"
                    onClick={() => setShowModelsMenu(false)}
                  />
                  <div className="absolute bottom-full left-0 z-40 mb-2 w-80 rounded-xl border border-zinc-800 bg-[#141418] p-3 shadow-2xl">
                    <div className="mb-2.5 flex items-center justify-between">
                      <span className="text-xs font-semibold text-zinc-100">
                        Model per Agent
                      </span>
                      <span className="text-[10px] text-zinc-500">Applies on next turn</span>
                    </div>
                    <div className="space-y-2.5">
                      {AGENT_THINKING_ROWS.map((row) => (
                        <div key={row.key}>
                          <div className="mb-1 flex items-baseline justify-between">
                            <span className="text-xs font-medium text-zinc-200">{row.label}</span>
                            <span className="text-[10px] text-zinc-500">{row.hint}</span>
                          </div>
                          <div className="relative">
                            <select
                              value={agentModels[row.key]}
                              onChange={(e) =>
                                onAgentModelsChange({
                                  ...agentModels,
                                  [row.key]: e.target.value,
                                })
                              }
                              className="w-full appearance-none rounded-lg border border-zinc-800/90 bg-[#0D0D11] py-1.5 pl-2.5 pr-7 text-xs font-medium text-zinc-200 transition hover:border-zinc-700 focus:border-zinc-600 focus:outline-none"
                            >
                              {availableModels.map((m) => (
                                <option key={m.id} value={m.id} className="bg-[#141418] text-zinc-100">
                                  {m.label}
                                </option>
                              ))}
                            </select>
                            <ChevronDown className="pointer-events-none absolute right-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </>
              )}
            </div>

            {/* Thinking Levels Popover */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setShowThinkingMenu((v) => !v);
                  setShowModeMenu(false);
                  setShowModelsMenu(false);
                }}
                title="Customize thinking level per agent type"
                className="flex h-8 items-center gap-1.5 rounded-lg border border-zinc-800/90 bg-[#1A1A20] px-2.5 text-xs text-zinc-300 transition hover:border-zinc-700 hover:bg-zinc-800/80"
              >
                <Brain className="h-3.5 w-3.5 text-zinc-400" />
                <span className="hidden sm:inline text-zinc-400">Thinking:</span>
                <span className="font-medium text-zinc-200">{activeThinkingSummary}</span>
                <SlidersHorizontal className="h-3 w-3 text-zinc-500" />
              </button>

              {showThinkingMenu && (
                <>
                  <div
                    className="fixed inset-0 z-30"
                    onClick={() => setShowThinkingMenu(false)}
                  />
                  <div className="absolute bottom-full left-0 z-40 mb-2 w-80 rounded-xl border border-zinc-800 bg-[#141418] p-3 shadow-2xl">
                    <div className="mb-2.5 flex items-center justify-between">
                      <span className="text-xs font-semibold text-zinc-100">
                        Thinking Depth per Agent
                      </span>
                      <span className="text-[10px] text-zinc-500">Applies on next turn</span>
                    </div>
                    <div className="space-y-3">
                      {AGENT_THINKING_ROWS.map((row) => (
                        <div key={row.key}>
                          <div className="mb-1 flex items-baseline justify-between">
                            <span className="text-xs font-medium text-zinc-200">{row.label}</span>
                            <span className="text-[10px] text-zinc-500">{row.hint}</span>
                          </div>
                          <div className="grid grid-cols-4 gap-1 rounded-lg bg-[#0D0D11] p-1">
                            {AVAILABLE_THINKING_LEVELS.map((lvl: ThinkingLevel) => {
                              const active = thinkingLevels[row.key] === lvl;
                              return (
                                <button
                                  key={lvl}
                                  type="button"
                                  onClick={() =>
                                    onThinkingLevelsChange({
                                      ...thinkingLevels,
                                      [row.key]: lvl,
                                    })
                                  }
                                  className={`rounded-md py-1 text-[11px] font-medium transition ${
                                    active
                                      ? 'bg-zinc-200 text-zinc-950 shadow-sm'
                                      : 'text-zinc-400 hover:bg-zinc-800/80 hover:text-zinc-200'
                                  }`}
                                >
                                  {lvl === 'Extra High' ? 'X-High' : lvl}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </>
              )}
            </div>

            {/* Router Backend Toggle (Web vs API) */}
            <div
              className="flex h-8 items-center rounded-lg border border-zinc-800/90 bg-[#0D0D11] p-0.5"
              title="Select LLM routing backend: AI Studio Web or Vertex AI API"
            >
              <button
                type="button"
                onClick={() => onRouterBackendChange('web')}
                className={`flex h-full items-center gap-1 rounded-md px-2 text-[11px] font-medium transition ${
                  routerBackend === 'web'
                    ? 'bg-zinc-200 text-zinc-950 shadow-sm'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <Globe className="h-3 w-3" />
                <span>Web</span>
              </button>
              <button
                type="button"
                onClick={() => onRouterBackendChange('api')}
                className={`flex h-full items-center gap-1 rounded-md px-2 text-[11px] font-medium transition ${
                  routerBackend === 'api'
                    ? 'bg-zinc-200 text-zinc-950 shadow-sm'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <Cloud className="h-3 w-3" />
                <span>API</span>
              </button>
            </div>
          </div>

          {/* Send or Stop Button */}
          {isRunning && onStop ? (
            <button
              type="button"
              onClick={onStop}
              title="Stop current run"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-zinc-200 text-zinc-950 transition hover:bg-white"
            >
              <Square className="h-3.5 w-3.5 fill-current" />
            </button>
          ) : (
            <button
              type="button"
              disabled={!promptText.trim() || isRunning}
              onClick={onSubmit}
              title="Send message (Enter)"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-zinc-100 text-zinc-950 transition hover:bg-white disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-600"
            >
              <ArrowUp className="h-4 w-4 stroke-[2.25]" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
