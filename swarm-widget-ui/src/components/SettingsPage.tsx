import React, { useEffect, useState } from 'react';
import {
  Check,
  Cpu,
  Eye,
  EyeOff,
  FolderOpen,
  Globe,
  RotateCcw,
  Sliders,
  Sparkles,
  Zap,
} from 'lucide-react';
import {
  AgentModelsConfig,
  AgentRoleKey,
  AnalyzerSettingsConfig,
  AVAILABLE_THINKING_LEVELS,
  DEFAULT_AGENT_MODELS,
  DEFAULT_ANALYZER_SETTINGS,
  DEFAULT_THINKING_LEVELS,
  ModelOption,
  OrchestrationMode,
  RouterBackend,
  ThinkingLevel,
  ThinkingLevelsConfig,
} from '../types/swarm';

interface SettingsPageProps {
  workspaceRoot: string;
  orchestrationMode: OrchestrationMode;
  routerBackend: RouterBackend;
  chromeHeadless: boolean;
  thinkingLevels: ThinkingLevelsConfig;
  agentModels: AgentModelsConfig;
  analyzerSettings: AnalyzerSettingsConfig;
  availableModels: ModelOption[];
  onWorkspaceChange: (path: string) => Promise<void>;
  onBrowseWorkspace: () => Promise<void>;
  onOrchestrationModeChange: (mode: OrchestrationMode) => void;
  onRouterBackendChange: (backend: RouterBackend) => void;
  onChromeHeadlessChange: (headless: boolean) => Promise<void>;
  onThinkingLevelsChange: (levels: ThinkingLevelsConfig) => void;
  onAgentModelsChange: (models: AgentModelsConfig) => void;
  onAnalyzerSettingsChange: (settings: AnalyzerSettingsConfig) => void;
}

const ROLE_LABELS: { key: AgentRoleKey; label: string; description: string }[] = [
  {
    key: 'quick_chat',
    label: 'Quick Chat',
    description: 'Single-agent direct mode with no subagent spawning.',
  },
  {
    key: 'main_orchestrator',
    label: 'Main Orchestrator',
    description: 'Top-level planner & coordinator in Half and Full Swarm.',
  },
  {
    key: 'sub_orchestrator',
    label: 'Sub-Orchestrator',
    description: 'Mid-tier branch manager used in Full Swarm mode.',
  },
  {
    key: 'worker',
    label: 'Worker',
    description: 'Leaf execution agent handling code edits, shell runs, and research.',
  },
];

const MODE_OPTIONS: { id: OrchestrationMode; label: string; desc: string }[] = [
  { id: 'quick', label: 'Quick Chat', desc: 'Single agent, lowest overhead' },
  { id: 'half', label: 'Half Swarm', desc: 'Main orchestrator + parallel workers' },
  { id: 'full', label: 'Full Swarm', desc: 'Main + sub-orchestrators + workers' },
];

export const SettingsPage: React.FC<SettingsPageProps> = ({
  workspaceRoot,
  orchestrationMode,
  routerBackend,
  chromeHeadless,
  thinkingLevels,
  agentModels,
  analyzerSettings,
  availableModels,
  onWorkspaceChange,
  onBrowseWorkspace,
  onOrchestrationModeChange,
  onRouterBackendChange,
  onChromeHeadlessChange,
  onThinkingLevelsChange,
  onAgentModelsChange,
  onAnalyzerSettingsChange,
}) => {
  const [wsInput, setWsInput] = useState(workspaceRoot);
  const [wsError, setWsError] = useState<string | null>(null);
  const [savedBanner, setSavedBanner] = useState(false);

  useEffect(() => {
    setWsInput(workspaceRoot);
  }, [workspaceRoot]);

  const flashSaved = () => {
    setSavedBanner(true);
    window.setTimeout(() => setSavedBanner(false), 1800);
  };

  const handleApplyWs = async () => {
    if (!wsInput.trim()) return;
    setWsError(null);
    try {
      await onWorkspaceChange(wsInput.trim());
      flashSaved();
    } catch (err) {
      setWsError(err instanceof Error ? err.message : 'Invalid directory');
    }
  };

  const handleResetDefaults = () => {
    onOrchestrationModeChange('quick');
    onRouterBackendChange('web');
    onThinkingLevelsChange({ ...DEFAULT_THINKING_LEVELS });
    onAgentModelsChange({ ...DEFAULT_AGENT_MODELS });
    onAnalyzerSettingsChange({ ...DEFAULT_ANALYZER_SETTINGS });
    flashSaved();
  };

  return (
    <div className="flex-1 overflow-y-auto px-6 py-6">
      <div className="mx-auto w-full max-w-3xl space-y-6">
        {/* Page Header */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold tracking-tight text-zinc-100">
              Global Defaults &amp; Settings
            </h1>
            <p className="mt-0.5 text-xs text-zinc-500">
              Automatically saved to <span className="font-mono text-zinc-400">~/.agents/config/ui_settings.json</span> and restored on launch.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {savedBanner && (
              <span className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] text-emerald-300">
                <Check className="h-3 w-3" />
                Saved
              </span>
            )}
            <button
              type="button"
              onClick={handleResetDefaults}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-[#121216] px-2.5 py-1.5 text-xs text-zinc-400 transition hover:border-zinc-700 hover:text-zinc-100"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Reset Defaults</span>
            </button>
          </div>
        </div>

        {/* Startup Mode */}
        <section className="rounded-2xl border border-zinc-800/80 bg-[#121216] p-4 space-y-3">
          <div className="flex items-center gap-2">
            <Sliders className="h-4 w-4 text-zinc-400" />
            <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-300">
              Default Startup Mode
            </h2>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {MODE_OPTIONS.map((opt) => {
              const active = orchestrationMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    onOrchestrationModeChange(opt.id);
                    flashSaved();
                  }}
                  className={`rounded-xl border p-3 text-left transition ${
                    active
                      ? 'border-zinc-500 bg-[#1A1A22] text-zinc-100'
                      : 'border-zinc-800 bg-[#0D0D11] text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                  }`}
                >
                  <div className="text-xs font-semibold">{opt.label}</div>
                  <div className="mt-0.5 text-[11px] text-zinc-500">{opt.desc}</div>
                </button>
              );
            })}
          </div>
        </section>

        {/* Prompt Router Backend & Chrome Mode */}
        <section className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="rounded-2xl border border-zinc-800/80 bg-[#121216] p-4 space-y-3">
            <div className="flex items-center gap-2">
              <Globe className="h-4 w-4 text-zinc-400" />
              <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-300">
                Default Prompt Router
              </h2>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  onRouterBackendChange('web');
                  flashSaved();
                }}
                className={`rounded-xl border px-3 py-2.5 text-left transition ${
                  routerBackend === 'web'
                    ? 'border-zinc-500 bg-[#1A1A22] text-zinc-100'
                    : 'border-zinc-800 bg-[#0D0D11] text-zinc-400 hover:border-zinc-700'
                }`}
              >
                <div className="flex items-center gap-1.5 text-xs font-semibold">
                  <Globe className="h-3.5 w-3.5" />
                  <span>Web (AI Studio)</span>
                </div>
                <div className="mt-0.5 text-[10.5px] text-zinc-500">$0 browser automation</div>
              </button>
              <button
                type="button"
                onClick={() => {
                  onRouterBackendChange('api');
                  flashSaved();
                }}
                className={`rounded-xl border px-3 py-2.5 text-left transition ${
                  routerBackend === 'api'
                    ? 'border-zinc-500 bg-[#1A1A22] text-zinc-100'
                    : 'border-zinc-800 bg-[#0D0D11] text-zinc-400 hover:border-zinc-700'
                }`}
              >
                <div className="flex items-center gap-1.5 text-xs font-semibold">
                  <Zap className="h-3.5 w-3.5" />
                  <span>API (Vertex)</span>
                </div>
                <div className="mt-0.5 text-[10.5px] text-zinc-500">Direct billed API</div>
              </button>
            </div>
          </div>

          <div className="rounded-2xl border border-zinc-800/80 bg-[#121216] p-4 space-y-3">
            <div className="flex items-center gap-2">
              {chromeHeadless ? (
                <EyeOff className="h-4 w-4 text-zinc-400" />
              ) : (
                <Eye className="h-4 w-4 text-zinc-400" />
              )}
              <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-300">
                Chrome Window Mode
              </h2>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={async () => {
                  await onChromeHeadlessChange(false);
                  flashSaved();
                }}
                className={`rounded-xl border px-3 py-2.5 text-left transition ${
                  !chromeHeadless
                    ? 'border-zinc-500 bg-[#1A1A22] text-zinc-100'
                    : 'border-zinc-800 bg-[#0D0D11] text-zinc-400 hover:border-zinc-700'
                }`}
              >
                <div className="flex items-center gap-1.5 text-xs font-semibold">
                  <Eye className="h-3.5 w-3.5" />
                  <span>Headed</span>
                </div>
                <div className="mt-0.5 text-[10.5px] text-zinc-500">Visible browser window</div>
              </button>
              <button
                type="button"
                onClick={async () => {
                  await onChromeHeadlessChange(true);
                  flashSaved();
                }}
                className={`rounded-xl border px-3 py-2.5 text-left transition ${
                  chromeHeadless
                    ? 'border-zinc-500 bg-[#1A1A22] text-zinc-100'
                    : 'border-zinc-800 bg-[#0D0D11] text-zinc-400 hover:border-zinc-700'
                }`}
              >
                <div className="flex items-center gap-1.5 text-xs font-semibold">
                  <EyeOff className="h-3.5 w-3.5" />
                  <span>Headless</span>
                </div>
                <div className="mt-0.5 text-[10.5px] text-zinc-500">Invisible background</div>
              </button>
            </div>
          </div>
        </section>

        {/* Working Directory */}
        <section className="rounded-2xl border border-zinc-800/80 bg-[#121216] p-4 space-y-3">
          <div className="flex items-center gap-2">
            <FolderOpen className="h-4 w-4 text-zinc-400" />
            <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-300">
              Default Working Directory
            </h2>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={wsInput}
              onChange={(e) => setWsInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleApplyWs();
              }}
              className="flex-1 rounded-xl border border-zinc-800 bg-[#0D0D11] px-3 py-2 font-mono text-xs text-zinc-100 focus:border-zinc-600 focus:outline-none"
            />
            <button
              type="button"
              onClick={handleApplyWs}
              className="rounded-xl border border-zinc-700 bg-zinc-800 px-3 py-2 text-xs font-medium text-zinc-100 transition hover:bg-zinc-700"
            >
              Apply
            </button>
            <button
              type="button"
              onClick={async () => {
                await onBrowseWorkspace();
                flashSaved();
              }}
              className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-800 bg-[#0D0D11] px-3 py-2 text-xs text-zinc-300 transition hover:border-zinc-700 hover:text-white"
            >
              <FolderOpen className="h-3.5 w-3.5" />
              <span>Browse</span>
            </button>
          </div>
          {wsError && <p className="font-mono text-[11px] text-rose-400">{wsError}</p>}
        </section>

        {/* Models & Thinking Levels per Role */}
        <section className="rounded-2xl border border-zinc-800/80 bg-[#121216] p-4 space-y-3">
          <div className="flex items-center gap-2">
            <Cpu className="h-4 w-4 text-zinc-400" />
            <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-300">
              Models &amp; Thinking Levels per Role
            </h2>
          </div>

          <div className="space-y-2.5">
            {ROLE_LABELS.map((role) => (
              <div
                key={role.key}
                className="flex flex-col gap-2.5 rounded-xl border border-zinc-800/80 bg-[#0D0D11] p-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-zinc-200">{role.label}</div>
                  <div className="text-[11px] text-zinc-500">{role.description}</div>
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  <select
                    value={agentModels[role.key]}
                    onChange={(e) => {
                      onAgentModelsChange({
                        ...agentModels,
                        [role.key]: e.target.value,
                      });
                      flashSaved();
                    }}
                    className="rounded-lg border border-zinc-800 bg-[#141418] px-2.5 py-1.5 font-mono text-[11px] text-zinc-200 focus:border-zinc-600 focus:outline-none"
                  >
                    {availableModels.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                  </select>

                  <select
                    value={thinkingLevels[role.key]}
                    onChange={(e) => {
                      onThinkingLevelsChange({
                        ...thinkingLevels,
                        [role.key]: e.target.value as ThinkingLevel,
                      });
                      flashSaved();
                    }}
                    className="rounded-lg border border-zinc-800 bg-[#141418] px-2.5 py-1.5 text-[11px] text-zinc-200 focus:border-zinc-600 focus:outline-none"
                  >
                    {AVAILABLE_THINKING_LEVELS.map((lvl) => (
                      <option key={lvl} value={lvl}>
                        {lvl}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Analyze Session (Post-Run Optimizer) */}
        <section className="rounded-2xl border border-zinc-800/80 bg-[#121216] p-4 space-y-3">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-zinc-400" />
            <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-300">
              Analyze Session (Post-Run Optimizer)
            </h2>
          </div>

          <div className="space-y-2.5">
            {/* Analyzer Orchestrator */}
            <div className="flex flex-col gap-2.5 rounded-xl border border-zinc-800/80 bg-[#0D0D11] p-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <div className="text-xs font-semibold text-zinc-200">Analyzer Orchestrator</div>
                <div className="text-[11px] text-zinc-500">
                  Evaluates subagent findings and writes updates to AGENTS.md, prompts, and skills.
                </div>
              </div>

              <div className="flex shrink-0 flex-wrap items-center gap-2">
                <select
                  value={analyzerSettings.orchestrator_model}
                  onChange={(e) => {
                    onAnalyzerSettingsChange({
                      ...analyzerSettings,
                      orchestrator_model: e.target.value,
                    });
                    flashSaved();
                  }}
                  className="rounded-lg border border-zinc-800 bg-[#141418] px-2.5 py-1.5 font-mono text-[11px] text-zinc-200 focus:border-zinc-600 focus:outline-none"
                >
                  {availableModels.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>

                <select
                  value={analyzerSettings.orchestrator_thinking_level}
                  onChange={(e) => {
                    onAnalyzerSettingsChange({
                      ...analyzerSettings,
                      orchestrator_thinking_level: e.target.value as ThinkingLevel,
                    });
                    flashSaved();
                  }}
                  className="rounded-lg border border-zinc-800 bg-[#141418] px-2.5 py-1.5 text-[11px] text-zinc-200 focus:border-zinc-600 focus:outline-none"
                >
                  {AVAILABLE_THINKING_LEVELS.map((lvl) => (
                    <option key={lvl} value={lvl}>
                      {lvl}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Analyzer Subagents */}
            <div className="flex flex-col gap-2.5 rounded-xl border border-zinc-800/80 bg-[#0D0D11] p-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <div className="text-xs font-semibold text-zinc-200">Analyzer Subagents</div>
                <div className="text-[11px] text-zinc-500">
                  Parallel specialist auditors (efficiency, latency, discovery, friction, batching, correctness, verification, delegation, memory, UX, security).
                </div>
              </div>

              <div className="flex shrink-0 flex-wrap items-center gap-2">
                <select
                  value={analyzerSettings.subagent_model}
                  onChange={(e) => {
                    onAnalyzerSettingsChange({
                      ...analyzerSettings,
                      subagent_model: e.target.value,
                    });
                    flashSaved();
                  }}
                  className="rounded-lg border border-zinc-800 bg-[#141418] px-2.5 py-1.5 font-mono text-[11px] text-zinc-200 focus:border-zinc-600 focus:outline-none"
                >
                  {availableModels.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>

                <select
                  value={analyzerSettings.subagent_thinking_level}
                  onChange={(e) => {
                    onAnalyzerSettingsChange({
                      ...analyzerSettings,
                      subagent_thinking_level: e.target.value as ThinkingLevel,
                    });
                    flashSaved();
                  }}
                  className="rounded-lg border border-zinc-800 bg-[#141418] px-2.5 py-1.5 text-[11px] text-zinc-200 focus:border-zinc-600 focus:outline-none"
                >
                  {AVAILABLE_THINKING_LEVELS.map((lvl) => (
                    <option key={lvl} value={lvl}>
                      {lvl}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
};
