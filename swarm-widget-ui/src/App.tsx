import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  Database,
  Eye,
  EyeOff,
  FolderOpen,
  History,
  Menu,
  MessageSquare,
  Network,
  PanelRight,
  Plus,
  Settings,
  Sparkles,
  Upload,
  WifiOff,
  X,
} from 'lucide-react';
import {
  AgentIterationEvent,
  AgentModelsConfig,
  AgentNodeData,
  AnalyzerReport,
  AnalyzerSettingsConfig,
  ChatTurn,
  CommandEvent,
  DEFAULT_AGENT_MODELS,
  DEFAULT_ANALYZER_SETTINGS,
  DEFAULT_AVAILABLE_MODELS,
  DEFAULT_THINKING_LEVELS,
  HITLBlocker,
  ModelOption,
  OrchestrationMode,
  RouterBackend,
  SessionSummary,
  SwarmSocketEvent,
  ThinkingLevelsConfig,
} from './types/swarm';
import { swarmBridge } from './services/swarmBridge';
import { ChatView } from './components/ChatView';
import { SwarmCanvas } from './components/SwarmCanvas';
import { PromptComposer } from './components/PromptComposer';
import { TerminalDrawer } from './components/TerminalDrawer';
import { PostRunAnalyticsModal } from './components/PostRunAnalyticsModal';
import { DevTestControls } from './components/DevTestControls';
import { HistoryPage } from './components/HistoryPage';
import { SettingsPage } from './components/SettingsPage';
import { IngestorPage } from './components/IngestorPage';

type ViewMode = 'chat' | 'nodes';
type AppPage = 'chat' | 'history' | 'settings' | 'ingestor';
const VIEW_TABS: ViewMode[] = ['chat', 'nodes'];

declare global {
  interface Window {
    __onNativeDragState?: (active: boolean) => void;
    __onNativeFileDrop?: (paths: string[]) => void;
    __switchViewTab?: (direction: 'left' | 'right') => void;
  }
}

export const App: React.FC = () => {
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [currentSession, setCurrentSession] = useState<SessionSummary>({
    chat_id: '',
    title: 'New Chat',
    workspace_root: '~/dev/local-swarm',
    overall_status: 'Idle',
    total_cost_usd: 0.0,
    timestamp: 'Now',
    chroma_status: 'Connected',
    connected_tools: ['Zsh', 'FileIO', 'ChromeCDP', 'ChromaDB'],
  });

  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [activeNodeTurnId, setActiveNodeTurnId] = useState<string | null>(null);
  const [agents, setAgents] = useState<AgentNodeData[]>([]);
  const [logs, setLogs] = useState<CommandEvent[]>([]);
  const [agentTurns, setAgentTurns] = useState<AgentIterationEvent[]>([]);
  const [blockers, setBlockers] = useState<HITLBlocker[]>([]);
  const [analyzerReport, setAnalyzerReport] = useState<AnalyzerReport | null>(null);

  // Navigation & UI States
  const [activePage, setActivePage] = useState<AppPage>('chat');
  const [isNavMenuOpen, setIsNavMenuOpen] = useState(false);
  const navMenuRef = useRef<HTMLDivElement>(null);
  const [viewMode, setViewMode] = useState<ViewMode>('chat');
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [isFeedbackMode, setIsFeedbackMode] = useState(false);
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);
  const [showReportModal, setShowReportModal] = useState(false);
  const [isConnected, setIsConnected] = useState(true);

  // Composer States (shared identically across Chat View & Node View)
  const [promptText, setPromptText] = useState('');
  const [attachments, setAttachments] = useState<string[]>([]);
  const [orchestrationMode, setOrchestrationMode] = useState<OrchestrationMode>('quick');
  const [routerBackend, setRouterBackend] = useState<RouterBackend>('web');
  const [chromeHeadless, setChromeHeadless] = useState<boolean>(false);
  const [isTogglingChromeMode, setIsTogglingChromeMode] = useState<boolean>(false);
  const [thinkingLevels, setThinkingLevels] = useState<ThinkingLevelsConfig>(
    DEFAULT_THINKING_LEVELS
  );
  const [agentModels, setAgentModels] = useState<AgentModelsConfig>(DEFAULT_AGENT_MODELS);
  const [analyzerSettings, setAnalyzerSettings] = useState<AnalyzerSettingsConfig>(
    DEFAULT_ANALYZER_SETTINGS
  );
  const [availableModels, setAvailableModels] = useState<ModelOption[]>(DEFAULT_AVAILABLE_MODELS);

  // Workspace Editing State
  const [isEditingWorkspace, setIsEditingWorkspace] = useState(false);
  const [workspaceDraft, setWorkspaceDraft] = useState('');
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);

  // Drag & Drop Overlay State
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const dragDepthRef = useRef(0);

  // Post-Run Feedback & Analyzer States
  const [feedbackText, setFeedbackText] = useState('');
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [analyzerError, setAnalyzerError] = useState<string | null>(null);
  const [cancellingAgentIds, setCancellingAgentIds] = useState<Set<string>>(new Set());

  const addAttachments = useCallback((files: string[]) => {
    if (!files.length) return;
    setAttachments((prev) => {
      const next = [...prev];
      for (const f of files) {
        if (f && !next.includes(f)) next.push(f);
      }
      return next;
    });
  }, []);

  const applySwarmEvent = useCallback((event: SwarmSocketEvent) => {
    switch (event.type) {
      case 'SESSION_UPDATED':
        setCurrentSession((prev) => {
          const patch = { ...event.payload };
          if (patch.title === null || patch.title === undefined) {
            delete patch.title;
          }
          return { ...prev, ...patch };
        });
        break;
      case 'TURN_STARTED':
        setTurns((prev) =>
          prev.some((t) => t.turn_id === event.payload.turn_id)
            ? prev
            : [...prev, event.payload]
        );
        setActiveNodeTurnId(event.payload.turn_id);
        break;
      case 'TURN_COMPLETED':
        setTurns((prev) =>
          prev.map((t) =>
            t.turn_id === event.payload.turn_id
              ? {
                  ...t,
                  status: event.payload.status,
                  assistant_response: event.payload.assistant_response,
                  assistant_summary: event.payload.assistant_summary,
                  duration_sec: event.payload.duration_sec,
                }
              : t
          )
        );
        break;
      case 'AGENT_SPAWNED':
        setAgents((prev) => {
          const matchIdx = prev.findIndex(
            (a) => a.agent_id === event.payload.agent_id && a.turn_id === event.payload.turn_id
          );
          if (matchIdx >= 0) {
            const copy = [...prev];
            copy[matchIdx] = { ...copy[matchIdx], ...event.payload };
            return copy;
          }
          return [...prev, event.payload];
        });
        break;
      case 'AGENT_UPDATED':
        setAgents((prev) =>
          prev.map((a) => {
            const matchesId = a.agent_id === event.payload.agent_id;
            const matchesTurn =
              !event.payload.turn_id || !a.turn_id || a.turn_id === event.payload.turn_id;
            return matchesId && matchesTurn ? { ...a, ...event.payload } : a;
          })
        );
        if (event.payload.status === 'failed' || event.payload.status === 'completed') {
          setCancellingAgentIds((prev) => {
            if (!prev.has(event.payload.agent_id)) return prev;
            const next = new Set(prev);
            next.delete(event.payload.agent_id);
            return next;
          });
        }
        break;
      case 'AGENT_TURN':
        setAgentTurns((prev) => [...prev, event.payload]);
        break;
      case 'COMMAND_LOGGED':
        setLogs((prev) => [...prev, event.payload]);
        break;
      case 'HITL_REQUIRED':
        setBlockers((prev) => [...prev, event.payload]);
        setAgents((prev) =>
          prev.map((a) =>
            a.agent_id === event.payload.agent_id
              ? { ...a, status: 'waiting', active_blocker: event.payload }
              : a
          )
        );
        break;
      case 'HITL_RESOLVED':
        setBlockers((prev) => prev.filter((b) => b.blocker_id !== event.payload.blocker_id));
        setAgents((prev) =>
          prev.map((a) =>
            a.agent_id === event.payload.agent_id
              ? { ...a, status: 'executing', active_blocker: null }
              : a
          )
        );
        break;
      case 'ANALYZER_REPORT':
        setAnalyzerReport(event.payload);
        setShowReportModal(true);
        break;
    }
  }, []);

  const configLoadedRef = useRef(false);

  // Connect to backend & fetch config/sessions
  useEffect(() => {
    swarmBridge.fetchSessions().then(setSessions).catch(console.error);
    swarmBridge
      .fetchConfig()
      .then((cfg) => {
        setCurrentSession((prev) => ({
          ...prev,
          workspace_root: cfg.workspace_root,
          chroma_status: cfg.chroma_status,
          connected_tools: cfg.connected_tools,
        }));
        if (
          cfg.default_orchestration_mode === 'quick' ||
          cfg.default_orchestration_mode === 'half' ||
          cfg.default_orchestration_mode === 'full'
        ) {
          setOrchestrationMode(cfg.default_orchestration_mode);
        }
        if (cfg.default_router_backend === 'api' || cfg.default_router_backend === 'web') {
          setRouterBackend(cfg.default_router_backend);
        }
        if (typeof cfg.chrome_headless === 'boolean') {
          setChromeHeadless(cfg.chrome_headless);
        }
        if (cfg.default_thinking_levels) {
          setThinkingLevels((prev) => ({
            ...prev,
            ...cfg.default_thinking_levels,
          }));
        }
        if (cfg.default_agent_models) {
          setAgentModels((prev) => ({
            ...prev,
            ...cfg.default_agent_models,
          }));
        }
        if (cfg.default_analyzer_config) {
          setAnalyzerSettings((prev) => ({
            ...prev,
            ...cfg.default_analyzer_config,
          }));
        }
        if (Array.isArray(cfg.available_models) && cfg.available_models.length > 0) {
          setAvailableModels(cfg.available_models);
        }
        window.setTimeout(() => {
          configLoadedRef.current = true;
        }, 0);
      })
      .catch((err) => {
        console.error(err);
        configLoadedRef.current = true;
      });

    const unsubscribe = swarmBridge.connect(applySwarmEvent, setIsConnected);
    return () => unsubscribe();
  }, [applySwarmEvent]);

  // Persist last-used settings (mode, backend, thinking levels, models, analyzer) whenever changed
  useEffect(() => {
    if (!configLoadedRef.current) return;
    swarmBridge
      .saveSettings({
        orchestration_mode: orchestrationMode,
        router_backend: routerBackend,
        thinking_levels: thinkingLevels,
        agent_models: agentModels,
        analyzer: analyzerSettings,
      })
      .catch(() => {});
  }, [orchestrationMode, routerBackend, thinkingLevels, agentModels, analyzerSettings]);

  // Native macOS WKWebView drag-and-drop & tab-switch bridge hooks
  useEffect(() => {
    window.__onNativeDragState = (active: boolean) => {
      setIsDraggingFiles(active);
    };
    window.__onNativeFileDrop = (paths: string[]) => {
      setIsDraggingFiles(false);
      addAttachments(paths);
    };
    window.__switchViewTab = (direction: 'left' | 'right') => {
      setViewMode((current) => {
        const idx = VIEW_TABS.indexOf(current);
        const nextIdx =
          direction === 'left'
            ? Math.max(0, idx - 1)
            : Math.min(VIEW_TABS.length - 1, idx + 1);
        return VIEW_TABS[nextIdx];
      });
    };
    return () => {
      delete window.__onNativeDragState;
      delete window.__onNativeFileDrop;
      delete window.__switchViewTab;
    };
  }, [addAttachments]);

  // Browser drag-and-drop handlers (with file upload staging for browser mode)
  const handleDragEnter = (e: React.DragEvent) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setIsDraggingFiles(true);
  };

  const handleDragOver = (e: React.DragEvent) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };

  const handleDragLeave = (e: React.DragEvent) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDraggingFiles(false);
    }
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    dragDepthRef.current = 0;
    setIsDraggingFiles(false);

    const droppedFiles = Array.from(e.dataTransfer?.files || []);
    if (droppedFiles.length === 0) return;

    const uploadedPaths: string[] = [];
    for (const file of droppedFiles) {
      try {
        const base64 = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ''));
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(file);
        });
        const res = await swarmBridge.uploadDroppedFile(file.name, base64);
        if (res?.path) uploadedPaths.push(res.path);
      } catch (err) {
        console.error(`Failed to stage dropped file ${file.name}:`, err);
      }
    }
    addAttachments(uploadedPaths);
  };

  const handleCreateNewSession = useCallback(async () => {
    const fresh = await swarmBridge.createNewSession();
    setCurrentSession(fresh);
    setTurns([]);
    setActiveNodeTurnId(null);
    setAgents([]);
    setLogs([]);
    setAgentTurns([]);
    setBlockers([]);
    setAnalyzerReport(null);
    setFeedbackText('');
    setAnalyzerError(null);
    setSelectedAgentId(null);
    setIsFeedbackMode(false);
    setIsDrawerOpen(false);
    setActivePage('chat');
    swarmBridge.fetchSessions().then(setSessions).catch(console.error);
  }, []);

  const handleLoadSession = useCallback(async (chatId: string) => {
    const data = await swarmBridge.loadSession(chatId);
    setCurrentSession(data.session);
    setTurns(data.turns || []);
    setActiveNodeTurnId(
      data.turns?.length ? data.turns[data.turns.length - 1].turn_id : null
    );
    setAgents(data.agents || []);
    setLogs(data.logs || []);
    setAgentTurns(data.agent_turns || []);
    setBlockers([]);
    setAnalyzerReport(data.report || null);
    setFeedbackText('');
    setAnalyzerError(null);
    setSelectedAgentId(null);
    setActivePage('chat');
  }, []);

  // Close hamburger nav menu on click-outside or Escape
  useEffect(() => {
    if (!isNavMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (navMenuRef.current && !navMenuRef.current.contains(e.target as Node)) {
        setIsNavMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsNavMenuOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [isNavMenuOpen]);

  // Keyboard shortcuts: Cmd+Q (Left Tab), Cmd+W (Right Tab), Cmd+N (New Chat), Cmd+B (Sidebar), Cmd+Shift+V (Toggle View)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      const key = e.key.toLowerCase();
      if (key === 'q' && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        window.__switchViewTab?.('left');
      } else if (key === 'w' && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        window.__switchViewTab?.('right');
      } else if (key === 'n' && !e.shiftKey) {
        e.preventDefault();
        handleCreateNewSession();
      } else if (key === 'b' && !e.shiftKey) {
        e.preventDefault();
        setIsSidebarOpen((v) => !v);
      } else if (key === 'v' && e.shiftKey) {
        e.preventDefault();
        setViewMode((v) => (v === 'chat' ? 'nodes' : 'chat'));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleCreateNewSession]);

  const isRunning =
    currentSession.overall_status === 'Running' || turns.some((t) => t.status === 'running');

  const handleSubmitPrompt = () => {
    const submittedPrompt = promptText.trim();
    if (!submittedPrompt || isRunning) return;
    const submittedAttachments = [...attachments];

    setPromptText('');
    setAttachments([]);

    swarmBridge
      .deploySwarm(submittedPrompt, submittedAttachments, {
        workspace_root: currentSession.workspace_root,
        chat_id: currentSession.chat_id || undefined,
        orchestration_mode: orchestrationMode,
        router_backend: routerBackend,
        thinking_levels: thinkingLevels,
        agent_models: agentModels,
      })
      .then(() => swarmBridge.fetchSessions().then(setSessions).catch(() => {}))
      .catch(console.error);
  };

  const handleRetryTurn = useCallback(
    (turn: ChatTurn) => {
      if (isRunning || !turn.user_prompt.trim()) return;
      swarmBridge
        .deploySwarm(turn.user_prompt, turn.attachments || [], {
          workspace_root: currentSession.workspace_root,
          chat_id: currentSession.chat_id || undefined,
          orchestration_mode: turn.orchestration_mode || orchestrationMode,
          router_backend: routerBackend,
          thinking_levels: thinkingLevels,
          agent_models: agentModels,
        })
        .then(() => swarmBridge.fetchSessions().then(setSessions).catch(() => {}))
        .catch(console.error);
    },
    [
      isRunning,
      currentSession.workspace_root,
      currentSession.chat_id,
      orchestrationMode,
      routerBackend,
      thinkingLevels,
      agentModels,
    ]
  );

  const handleCancelAgent = useCallback(async (agentId: string) => {
    setCancellingAgentIds((prev) => {
      const next = new Set(prev);
      next.add(agentId);
      return next;
    });
    try {
      const res = await swarmBridge.cancelAgent(agentId);
      if (res?.cancelled_agent_ids?.length) {
        setCancellingAgentIds((prev) => {
          const next = new Set(prev);
          res.cancelled_agent_ids.forEach((id) => next.add(id));
          return next;
        });
      }
    } catch (err) {
      console.error('Failed to cancel agent:', err);
      setCancellingAgentIds((prev) => {
        const next = new Set(prev);
        next.delete(agentId);
        return next;
      });
    }
  }, []);

  const handleStopCurrentRun = () => {
    handleCancelAgent('main');
  };

  const handleRunAnalyzer = async (feedback: string) => {
    if (!currentSession.chat_id || isAnalyzing) return;
    setIsAnalyzing(true);
    setAnalyzerError(null);
    try {
      const report = await swarmBridge.runAnalyzer(
        currentSession.chat_id,
        feedback,
        routerBackend,
        analyzerSettings
      );
      setAnalyzerReport(report);
      setShowReportModal(true);
    } catch (err) {
      setAnalyzerError(err instanceof Error ? err.message : 'Analyzer failed');
    } finally {
      setIsAnalyzing(false);
    }
  };

  const handleApplyWorkspace = async () => {
    if (!workspaceDraft.trim()) return;
    try {
      setWorkspaceError(null);
      const res = await swarmBridge.setWorkspace(workspaceDraft.trim());
      setCurrentSession((prev) => ({ ...prev, workspace_root: res.workspace_root }));
      setIsEditingWorkspace(false);
    } catch (err) {
      setWorkspaceError(err instanceof Error ? err.message : 'Invalid directory');
    }
  };

  const handleBrowseWorkspace = async () => {
    try {
      setWorkspaceError(null);
      const res = await swarmBridge.pickWorkspace();
      if (!res.cancelled) {
        setCurrentSession((prev) => ({ ...prev, workspace_root: res.workspace_root }));
        setIsEditingWorkspace(false);
      }
    } catch (err) {
      setWorkspaceError(err instanceof Error ? err.message : 'Picker failed');
    }
  };

  const openFeedbackDrawer = () => {
    setIsFeedbackMode(true);
    setSelectedAgentId(null);
    setIsDrawerOpen(true);
  };

  const selectedAgent =
    !isFeedbackMode && selectedAgentId
      ? agents.find((a) => a.agent_id === selectedAgentId) || null
      : null;

  const totalCost = agents.reduce((acc, a) => acc + (a.cost_usd || 0), 0);

  return (
    <div
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className="relative flex h-screen w-screen flex-col overflow-hidden bg-[#0B0B0E] text-zinc-100"
    >
      {/* Full-Screen Drag & Drop Visual Indicator */}
      {isDraggingFiles && (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm">
          <div className="flex flex-col items-center gap-3 rounded-2xl border-2 border-dashed border-zinc-400/80 bg-[#141418]/95 px-12 py-10 shadow-2xl">
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-zinc-800 text-zinc-100">
              <Upload className="h-5 w-5" />
            </div>
            <div className="text-center">
              <p className="text-sm font-semibold text-zinc-100">Drop files to attach</p>
              <p className="mt-1 text-xs text-zinc-400">
                Files will be added as context to your next message
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Clean Top Navigation Header */}
      <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-zinc-800/80 bg-[#0D0D11] px-3.5 select-none">
        {/* Left: Hamburger Menu, Quick History Sidebar, New Chat, Workspace */}
        <div className="flex min-w-0 items-center gap-1.5">
          <div ref={navMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setIsNavMenuOpen((v) => !v)}
              className={`rounded-lg p-1.5 transition ${
                isNavMenuOpen || activePage !== 'chat'
                  ? 'bg-zinc-800 text-zinc-100'
                  : 'text-zinc-400 hover:bg-zinc-800/70 hover:text-zinc-100'
              }`}
              title="Navigation Menu"
            >
              <Menu className="h-4 w-4" />
            </button>

            {isNavMenuOpen && (
              <div className="absolute left-0 top-10 z-50 w-52 rounded-xl border border-zinc-800 bg-[#121216] p-1.5 shadow-2xl">
                {(
                  [
                    { id: 'chat', label: 'Chat', desc: 'Agent & Node Graph', icon: MessageSquare },
                    { id: 'history', label: 'History', desc: `${sessions.length} saved chats`, icon: History },
                    { id: 'settings', label: 'Settings', desc: 'Global defaults', icon: Settings },
                    { id: 'ingestor', label: 'Log Ingestor', desc: 'Telemetry → ChromaDB', icon: Database },
                  ] as const
                ).map((item) => {
                  const Icon = item.icon;
                  const active = activePage === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setActivePage(item.id);
                        setIsNavMenuOpen(false);
                        if (item.id === 'history') {
                          swarmBridge.fetchSessions().then(setSessions).catch(console.error);
                        }
                      }}
                      className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition ${
                        active
                          ? 'bg-zinc-800 text-zinc-100'
                          : 'text-zinc-400 hover:bg-zinc-800/60 hover:text-zinc-100'
                      }`}
                    >
                      <Icon className="h-4 w-4 shrink-0" />
                      <div className="min-w-0">
                        <div className="text-xs font-medium">{item.label}</div>
                        <div className="truncate text-[10px] text-zinc-500">{item.desc}</div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {activePage === 'chat' && (
            <button
              type="button"
              onClick={() => setIsSidebarOpen((v) => !v)}
              className={`rounded-lg p-1.5 transition ${
                isSidebarOpen
                  ? 'bg-zinc-800 text-zinc-100'
                  : 'text-zinc-400 hover:bg-zinc-800/70 hover:text-zinc-100'
              }`}
              title="Toggle Quick History Sidebar (Cmd+B)"
            >
              <History className="h-4 w-4" />
            </button>
          )}

          <button
            type="button"
            onClick={handleCreateNewSession}
            className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-zinc-800/70 hover:text-zinc-100"
            title="New Chat (Cmd+N)"
          >
            <Plus className="h-4 w-4" />
          </button>

          <div className="mx-1 h-4 w-px bg-zinc-800" />

          {isEditingWorkspace ? (
            <div className="flex items-center gap-1">
              <input
                type="text"
                autoFocus
                value={workspaceDraft}
                onChange={(e) => setWorkspaceDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleApplyWorkspace();
                  if (e.key === 'Escape') setIsEditingWorkspace(false);
                }}
                placeholder="/path/to/workspace"
                className="h-7 w-56 rounded-lg border border-zinc-700 bg-[#141418] px-2 font-mono text-[11px] text-white focus:border-zinc-500 focus:outline-none"
              />
              <button
                type="button"
                onClick={handleApplyWorkspace}
                className="rounded-md p-1 text-zinc-300 hover:bg-zinc-800 hover:text-white"
                title="Apply directory"
              >
                <Check className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={handleBrowseWorkspace}
                className="rounded-md p-1 text-zinc-400 hover:bg-zinc-800 hover:text-white"
                title="Browse in Finder"
              >
                <FolderOpen className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setIsEditingWorkspace(false);
                  setWorkspaceError(null);
                }}
                className="rounded-md p-1 text-zinc-500 hover:bg-zinc-800 hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
              {workspaceError && (
                <span className="font-mono text-[10px] text-rose-400">{workspaceError}</span>
              )}
            </div>
          ) : (
            <div className="flex min-w-0 items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  setWorkspaceDraft(currentSession.workspace_root);
                  setWorkspaceError(null);
                  setIsEditingWorkspace(true);
                }}
                className="max-w-[200px] truncate rounded-lg px-2 py-1 font-mono text-[11px] text-zinc-400 transition hover:bg-zinc-800/70 hover:text-zinc-100"
                title={`Workspace: ${currentSession.workspace_root} (click to edit)`}
              >
                {currentSession.workspace_root}
              </button>
              <button
                type="button"
                onClick={handleBrowseWorkspace}
                className="rounded-lg p-1 text-zinc-500 transition hover:bg-zinc-800/70 hover:text-zinc-200"
                title="Choose workspace folder"
              >
                <FolderOpen className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>

        {/* Center: Chat / Node View Segmented Toggle (or current page badge) */}
        {activePage === 'chat' ? (
          <div className="flex items-center rounded-xl border border-zinc-800/90 bg-[#141418] p-0.5">
            <button
              type="button"
              onClick={() => setViewMode('chat')}
              className={`flex items-center gap-1.5 rounded-lg px-3 py-1 text-xs font-medium transition ${
                viewMode === 'chat'
                  ? 'bg-zinc-200 text-zinc-950 shadow-sm'
                  : 'text-zinc-400 hover:text-zinc-100'
              }`}
            >
              <MessageSquare className="h-3.5 w-3.5" />
              <span>Chat</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('nodes')}
              className={`flex items-center gap-1.5 rounded-lg px-3 py-1 text-xs font-medium transition ${
                viewMode === 'nodes'
                  ? 'bg-zinc-200 text-zinc-950 shadow-sm'
                  : 'text-zinc-400 hover:text-zinc-100'
              }`}
            >
              <Network className="h-3.5 w-3.5" />
              <span>Nodes</span>
              {agents.length > 0 && (
                <span
                  className={`rounded-full px-1.5 py-0.2 font-mono text-[10px] ${
                    viewMode === 'nodes'
                      ? 'bg-zinc-950/15 text-zinc-900'
                      : 'bg-zinc-800 text-zinc-400'
                  }`}
                >
                  {agents.length}
                </span>
              )}
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <span className="rounded-lg border border-zinc-800 bg-[#141418] px-3 py-1 text-xs font-medium text-zinc-200">
              {activePage === 'history'
                ? 'History'
                : activePage === 'settings'
                ? 'Settings'
                : 'Log Ingestor'}
            </span>
          </div>
        )}

        {/* Right: Status, Blockers, Analyzer, Inspector */}
        <div className="flex items-center gap-1.5">
          {!isConnected && (
            <span
              className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-950/30 px-2 py-1 text-[11px] text-rose-300"
              title="Reconnecting to local swarm server..."
            >
              <WifiOff className="h-3 w-3" />
              <span className="hidden sm:inline">Reconnecting</span>
            </span>
          )}

          {blockers.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setSelectedAgentId(blockers[0].agent_id);
                setIsFeedbackMode(false);
                setIsDrawerOpen(true);
              }}
              className="rounded-lg border border-amber-500/50 bg-amber-500/15 px-2.5 py-1 text-[11px] font-medium text-amber-300 transition hover:bg-amber-500/25"
            >
              {blockers.length} Action Needed
            </button>
          )}

          {totalCost > 0 && (
            <span className="hidden md:inline-block rounded-lg border border-zinc-800/80 bg-[#141418] px-2 py-1 font-mono text-[11px] text-zinc-400">
              ${totalCost.toFixed(3)}
            </span>
          )}

          <button
            type="button"
            disabled={isTogglingChromeMode}
            onClick={async () => {
              const next = !chromeHeadless;
              setIsTogglingChromeMode(true);
              setChromeHeadless(next);
              try {
                const res = await swarmBridge.setChromeHeadless(next);
                setChromeHeadless(Boolean(res.chrome_headless));
              } catch (err) {
                console.error('Failed to switch Chrome mode:', err);
                setChromeHeadless(!next);
              } finally {
                setIsTogglingChromeMode(false);
              }
            }}
            title={
              chromeHeadless
                ? 'Chrome is Headless (invisible). Click to switch to Headed mode.'
                : 'Chrome is Headed (visible window). Click to switch to Headless mode.'
            }
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] font-medium transition disabled:opacity-50 ${
              chromeHeadless
                ? 'border-zinc-700 bg-zinc-800/90 text-zinc-100 hover:bg-zinc-800'
                : 'border-zinc-800/80 bg-[#141418] text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
            }`}
          >
            {chromeHeadless ? (
              <EyeOff className="h-3.5 w-3.5 text-zinc-300" />
            ) : (
              <Eye className="h-3.5 w-3.5 text-zinc-400" />
            )}
            <span className="hidden sm:inline">{chromeHeadless ? 'Headless' : 'Headed'}</span>
          </button>

          {currentSession.chat_id && (
            <button
              type="button"
              onClick={openFeedbackDrawer}
              title="Analyze Run & Give Feedback"
              className={`rounded-lg p-1.5 transition ${
                isDrawerOpen && isFeedbackMode
                  ? 'bg-zinc-800 text-zinc-100'
                  : 'text-zinc-400 hover:bg-zinc-800/70 hover:text-zinc-100'
              }`}
            >
              <Sparkles className="h-4 w-4" />
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              if (isDrawerOpen && !isFeedbackMode) {
                setIsDrawerOpen(false);
              } else {
                setIsFeedbackMode(false);
                setIsDrawerOpen(true);
              }
            }}
            title="Toggle Activity Inspector"
            className={`rounded-lg p-1.5 transition ${
              isDrawerOpen && !isFeedbackMode
                ? 'bg-zinc-800 text-zinc-100'
                : 'text-zinc-400 hover:bg-zinc-800/70 hover:text-zinc-100'
            }`}
          >
            <PanelRight className="h-4 w-4" />
          </button>
        </div>
      </header>

      <DevTestControls />

      {/* Main Content Body */}
      <div className="relative flex flex-1 overflow-hidden">
        {activePage === 'history' ? (
          <HistoryPage
            sessions={sessions}
            activeChatId={currentSession.chat_id}
            onSelectSession={handleLoadSession}
            onCreateNewSession={handleCreateNewSession}
            onRefreshSessions={() => {
              swarmBridge.fetchSessions().then(setSessions).catch(console.error);
            }}
          />
        ) : activePage === 'settings' ? (
          <SettingsPage
            workspaceRoot={currentSession.workspace_root}
            orchestrationMode={orchestrationMode}
            routerBackend={routerBackend}
            chromeHeadless={chromeHeadless}
            thinkingLevels={thinkingLevels}
            agentModels={agentModels}
            analyzerSettings={analyzerSettings}
            availableModels={availableModels}
            onWorkspaceChange={async (path) => {
              const res = await swarmBridge.setWorkspace(path);
              setCurrentSession((prev) => ({ ...prev, workspace_root: res.workspace_root }));
            }}
            onBrowseWorkspace={handleBrowseWorkspace}
            onOrchestrationModeChange={setOrchestrationMode}
            onRouterBackendChange={setRouterBackend}
            onChromeHeadlessChange={async (headless) => {
              const res = await swarmBridge.setChromeHeadless(headless);
              setChromeHeadless(Boolean(res.chrome_headless));
            }}
            onThinkingLevelsChange={setThinkingLevels}
            onAgentModelsChange={setAgentModels}
            onAnalyzerSettingsChange={setAnalyzerSettings}
          />
        ) : activePage === 'ingestor' ? (
          <IngestorPage availableModels={availableModels} />
        ) : (
          <>
            {/* Left History Sidebar */}
            {isSidebarOpen && (
              <aside className="flex w-64 shrink-0 flex-col border-r border-zinc-800/80 bg-[#0D0D11]">
                <div className="flex items-center justify-between border-b border-zinc-800/80 px-3.5 py-2.5">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
                    History
                  </span>
                  <button
                    type="button"
                    onClick={handleCreateNewSession}
                    className="flex items-center gap-1 rounded-md px-2 py-1 text-xs text-zinc-300 transition hover:bg-zinc-800 hover:text-white"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>New</span>
                  </button>
                </div>

                <div className="flex-1 space-y-1 overflow-y-auto p-2">
                  {sessions.length === 0 ? (
                    <p className="px-2 py-6 text-center text-xs text-zinc-600">No past chats yet.</p>
                  ) : (
                    sessions.map((s) => {
                      const active = currentSession.chat_id === s.chat_id;
                      return (
                        <button
                          key={s.chat_id}
                          type="button"
                          onClick={() => handleLoadSession(s.chat_id)}
                          className={`w-full rounded-xl border px-3 py-2 text-left transition ${
                            active
                              ? 'border-zinc-700 bg-[#18181F] text-zinc-100'
                              : 'border-transparent bg-transparent text-zinc-400 hover:bg-[#141418] hover:text-zinc-200'
                          }`}
                        >
                          <p className="line-clamp-1 text-xs font-medium">{s.title}</p>
                          <div className="mt-1 flex items-center justify-between font-mono text-[10px] text-zinc-500">
                            <span>{s.timestamp}</span>
                            <span>${s.total_cost_usd.toFixed(2)}</span>
                          </div>
                        </button>
                      );
                    })
                  )}
                </div>
              </aside>
            )}

            {/* Center Workspace: Chat View or Node View + Shared Bottom Composer */}
            <main className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[#0B0B0E]">
              {viewMode === 'chat' ? (
                <ChatView
                  turns={turns}
                  agents={agents}
                  logs={logs}
                  agentTurns={agentTurns}
                  blockers={blockers}
                  workspaceRoot={currentSession.workspace_root}
                  isAnyRunning={isRunning}
                  onResolveHitl={(blockerId, agentId, resolution) =>
                    swarmBridge.resolveHitl(blockerId, agentId, resolution)
                  }
                  onInspectTurnInNodes={(turnId) => {
                    setActiveNodeTurnId(turnId);
                    setViewMode('nodes');
                  }}
                  onOpenFeedback={openFeedbackDrawer}
                  onRetryTurn={handleRetryTurn}
                />
              ) : (
                <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                  <SwarmCanvas
                    turns={turns}
                    activeTurnId={activeNodeTurnId}
                    onSelectTurn={setActiveNodeTurnId}
                    agents={agents}
                    selectedAgentId={selectedAgentId}
                    cancellingAgentIds={cancellingAgentIds}
                    isAnyRunning={isRunning}
                    onSelectAgent={(agentId) => {
                      setSelectedAgentId(agentId);
                      setIsFeedbackMode(false);
                      setIsDrawerOpen(true);
                    }}
                    onCancelAgent={handleCancelAgent}
                    onRetryTurn={handleRetryTurn}
                    onOpenFeedback={openFeedbackDrawer}
                    hasAnalyzerReport={Boolean(analyzerReport)}
                  />
                </div>
              )}

              {/* Shared Rounded-Rectangle Prompt Composer */}
              <div className="shrink-0 bg-gradient-to-t from-[#0B0B0E] via-[#0B0B0E] to-transparent pt-1">
                <PromptComposer
                  promptText={promptText}
                  onPromptTextChange={setPromptText}
                  attachments={attachments}
                  onAddAttachments={addAttachments}
                  onRemoveAttachment={(file) =>
                    setAttachments((prev) => prev.filter((item) => item !== file))
                  }
                  orchestrationMode={orchestrationMode}
                  onOrchestrationModeChange={setOrchestrationMode}
                  routerBackend={routerBackend}
                  onRouterBackendChange={setRouterBackend}
                  thinkingLevels={thinkingLevels}
                  onThinkingLevelsChange={setThinkingLevels}
                  agentModels={agentModels}
                  onAgentModelsChange={setAgentModels}
                  availableModels={availableModels}
                  workspaceRoot={currentSession.workspace_root}
                  isRunning={isRunning}
                  onSubmit={handleSubmitPrompt}
                  onStop={handleStopCurrentRun}
                  placeholder={
                    turns.length > 0
                      ? 'Ask a follow-up in context... (type @ or drop files)'
                      : 'Message your agent... (type @ or drop files anywhere)'
                  }
                />
              </div>
            </main>

            {/* Right Activity / Feedback Drawer */}
            <TerminalDrawer
              isOpen={isDrawerOpen}
              isFeedbackMode={isFeedbackMode}
              selectedAgent={selectedAgent}
              isCancellingSelected={Boolean(
                selectedAgent && cancellingAgentIds.has(selectedAgent.agent_id)
              )}
              allLogs={logs}
              activeBlockers={blockers}
              analyzerReport={analyzerReport}
              isAnalyzing={isAnalyzing}
              analyzerError={analyzerError}
              feedbackText={feedbackText}
              routerBackend={routerBackend}
              enabledSubagents={analyzerSettings.enabled_subagents}
              onEnabledSubagentsChange={(next) =>
                setAnalyzerSettings((prev) => ({ ...prev, enabled_subagents: next }))
              }
              onFeedbackTextChange={setFeedbackText}
              onRunAnalyzer={handleRunAnalyzer}
              onOpenAnalyzerModal={() => setShowReportModal(true)}
              onCancelAgent={handleCancelAgent}
              onClose={() => setIsDrawerOpen(false)}
              onClearAgentFilter={() => setSelectedAgentId(null)}
              onResolveHitl={(blockerId, agentId, resolution) =>
                swarmBridge.resolveHitl(blockerId, agentId, resolution)
              }
            />
          </>
        )}
      </div>

      {showReportModal && (
        <PostRunAnalyticsModal
          report={analyzerReport}
          onClose={() => setShowReportModal(false)}
        />
      )}
    </div>
  );
};

export default App;
