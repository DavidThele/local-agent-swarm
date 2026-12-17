import {
  AgentIterationEvent,
  AgentModelsConfig,
  AgentNodeData,
  AnalyzerReport,
  AnalyzerSettingsConfig,
  ChatTurn,
  CommandEvent,
  DEFAULT_AGENT_MODELS,
  DEFAULT_AVAILABLE_MODELS,
  DEFAULT_THINKING_LEVELS,
  IngestorConfig,
  IngestorStatusResponse,
  ModelOption,
  OrchestrationMode,
  RouterBackend,
  SessionSummary,
  SwarmSocketEvent,
  ThinkingLevelsConfig,
} from '../types/swarm';

function shouldUseMockBridge(): boolean {
  if (typeof window === 'undefined') return true;
  const params = new URLSearchParams(window.location.search);
  if (params.get('live') === '1') return false;
  if (params.get('mock') === '1') return true;
  return window.location.port !== '8765';
}

export const USE_MOCK_BRIDGE = shouldUseMockBridge();

const apiOrigin =
  typeof window !== 'undefined' && window.location.port === '8765'
    ? window.location.origin
    : 'http://127.0.0.1:8765';

const wsOrigin = apiOrigin.replace(/^http/, 'ws');

export const BACKEND_CONFIG = {
  REST_BASE_URL: `${apiOrigin}/api`,
  WS_URL: `${wsOrigin}/ws/swarm`,
};

export type EventSubscriber = (event: SwarmSocketEvent) => void;
export type ConnectionSubscriber = (connected: boolean) => void;

export interface DeployOptions {
  workspace_root?: string;
  chat_id?: string;
  orchestration_mode?: OrchestrationMode;
  thinking_levels?: ThinkingLevelsConfig;
  agent_models?: AgentModelsConfig;
  router_backend?: RouterBackend;
  turn_id?: string;
}

export interface ISwarmBridge {
  connect(onEvent: EventSubscriber, onConnectionChange?: ConnectionSubscriber): () => void;
  fetchConfig(): Promise<{
    workspace_root: string;
    chroma_status: 'Connected' | 'Indexing' | 'Offline';
    connected_tools: string[];
    default_orchestration_mode?: OrchestrationMode;
    default_router_backend?: RouterBackend;
    chrome_headless?: boolean;
    default_thinking_levels?: Partial<ThinkingLevelsConfig>;
    default_agent_models?: Partial<AgentModelsConfig>;
    default_analyzer_config?: Partial<AnalyzerSettingsConfig>;
    available_models?: ModelOption[];
  }>;
  saveSettings(settings: {
    workspace_root?: string;
    orchestration_mode?: OrchestrationMode;
    router_backend?: RouterBackend;
    chrome_headless?: boolean;
    thinking_levels?: ThinkingLevelsConfig;
    agent_models?: AgentModelsConfig;
    analyzer?: AnalyzerSettingsConfig;
  }): Promise<void>;
  setChromeHeadless(headless: boolean): Promise<{ chrome_headless: boolean }>;
  setWorkspace(workspaceRoot: string): Promise<{ workspace_root: string }>;
  pickWorkspace(): Promise<{ cancelled: boolean; workspace_root: string }>;
  listWorkspaceFiles(query?: string): Promise<string[]>;
  pickFiles(): Promise<{ cancelled: boolean; files: string[] }>;
  uploadDroppedFile(filename: string, contentBase64: string): Promise<{ path: string; filename: string }>;
  createNewSession(): Promise<SessionSummary>;
  fetchSessions(): Promise<SessionSummary[]>;
  loadSession(chatId: string): Promise<{
    session: SessionSummary;
    turns: ChatTurn[];
    agents: AgentNodeData[];
    logs: CommandEvent[];
    agent_turns: AgentIterationEvent[];
    report?: AnalyzerReport;
  }>;
  deploySwarm(
    prompt: string,
    attachments: string[],
    options?: DeployOptions
  ): Promise<{ chat_id: string; turn_id?: string }>;
  runAnalyzer(
    chatId: string,
    userFeedback: string,
    routerBackend?: RouterBackend,
    analyzerConfig?: AnalyzerSettingsConfig
  ): Promise<AnalyzerReport>;
  resolveHitl(
    blockerId: string,
    agentId: string,
    resolution: { action: 'approve' | 'deny' | 'answer' | 'resume'; value?: string }
  ): Promise<void>;
  cancelAgent(agentId: string, reason?: string): Promise<{ cancelled_agent_ids: string[] }>;
  getIngestorStatus(): Promise<IngestorStatusResponse>;
  saveIngestorConfig(config: Partial<IngestorConfig>): Promise<{ status: string; config: IngestorConfig }>;
  runIngestor(payload: {
    action: 'all' | 'date' | 'raw';
    date_str?: string;
    raw_text?: string;
    backend?: RouterBackend;
    model?: string;
    thinking_level?: string;
    lines_per_chunk?: number;
    include_today?: boolean;
  }): Promise<IngestorStatusResponse>;
  stopIngestor(): Promise<IngestorStatusResponse>;
}

class LiveSwarmBridge implements ISwarmBridge {
  private ws: WebSocket | null = null;
  private subscribers: Set<EventSubscriber> = new Set();
  private connectionSubscribers: Set<ConnectionSubscriber> = new Set();
  private reconnectTimer: number | null = null;
  private reconnectAttempts = 0;
  private isConnected = false;

  private notifyConnection(connected: boolean) {
    this.isConnected = connected;
    this.connectionSubscribers.forEach((cb) => cb(connected));
  }

  private openSocket() {
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    const ws = new WebSocket(BACKEND_CONFIG.WS_URL);
    this.ws = ws;

    ws.onopen = () => {
      this.reconnectAttempts = 0;
      this.notifyConnection(true);
    };

    ws.onmessage = (msg) => {
      try {
        const parsed: SwarmSocketEvent = JSON.parse(msg.data);
        this.subscribers.forEach((sub) => sub(parsed));
      } catch (err) {
        console.error('[LiveSwarmBridge] Invalid WS payload:', err);
      }
    };

    ws.onclose = () => {
      this.notifyConnection(false);
      if (this.subscribers.size > 0) {
        const delay = Math.min(8000, 600 * Math.pow(1.6, this.reconnectAttempts));
        this.reconnectAttempts += 1;
        this.reconnectTimer = window.setTimeout(() => this.openSocket(), delay);
      }
    };

    ws.onerror = () => {
      ws.close();
    };
  }

  connect(onEvent: EventSubscriber, onConnectionChange?: ConnectionSubscriber): () => void {
    this.subscribers.add(onEvent);
    if (onConnectionChange) {
      this.connectionSubscribers.add(onConnectionChange);
      onConnectionChange(this.isConnected);
    }
    this.openSocket();

    return () => {
      this.subscribers.delete(onEvent);
      if (onConnectionChange) {
        this.connectionSubscribers.delete(onConnectionChange);
      }
      if (this.subscribers.size === 0 && this.reconnectTimer !== null) {
        window.clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
    };
  }

  async fetchConfig() {
    const res = await fetch(`${BACKEND_CONFIG.REST_BASE_URL}/config`);
    return res.json();
  }

  async saveSettings(settings: {
    workspace_root?: string;
    orchestration_mode?: OrchestrationMode;
    router_backend?: RouterBackend;
    chrome_headless?: boolean;
    thinking_levels?: ThinkingLevelsConfig;
    agent_models?: AgentModelsConfig;
    analyzer?: AnalyzerSettingsConfig;
  }): Promise<void> {
    await fetch(`${BACKEND_CONFIG.REST_BASE_URL}/config/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(settings),
    }).catch(() => {});
  }

  async setChromeHeadless(headless: boolean) {
    const res = await fetch(`${BACKEND_CONFIG.REST_BASE_URL}/chrome/mode`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ headless }),
    });
    if (!res.ok) throw new Error('Failed to update Chrome mode');
    return res.json();
  }

  async setWorkspace(workspaceRoot: string) {
    const res = await fetch(`${BACKEND_CONFIG.REST_BASE_URL}/workspace`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspace_root: workspaceRoot }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ detail: 'Invalid directory' }));
      throw new Error(err.detail || 'Invalid directory');
    }
    return res.json();
  }

  async pickWorkspace() {
    const res = await fetch(`${BACKEND_CONFIG.REST_BASE_URL}/workspace/pick`, { method: 'POST' });
    return res.json();
  }

  async listWorkspaceFiles(query = ''): Promise<string[]> {
    const params = new URLSearchParams();
    if (query) params.set('q', query);
    const res = await fetch(`${BACKEND_CONFIG.REST_BASE_URL}/workspace/files?${params.toString()}`);
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data.files) ? data.files : [];
  }

  async pickFiles(): Promise<{ cancelled: boolean; files: string[] }> {
    const res = await fetch(`${BACKEND_CONFIG.REST_BASE_URL}/workspace/pick-files`, {
      method: 'POST',
    });
    if (!res.ok) throw new Error('File picker failed');
    return res.json();
  }

  async uploadDroppedFile(filename: string, contentBase64: string) {
    const res = await fetch(`${BACKEND_CONFIG.REST_BASE_URL}/workspace/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename, content_base64: contentBase64 }),
    });
    if (!res.ok) throw new Error('Upload failed');
    return res.json();
  }

  async createNewSession(): Promise<SessionSummary> {
    const res = await fetch(`${BACKEND_CONFIG.REST_BASE_URL}/sessions/new`, { method: 'POST' });
    return res.json();
  }

  async fetchSessions(): Promise<SessionSummary[]> {
    const res = await fetch(`${BACKEND_CONFIG.REST_BASE_URL}/sessions`);
    return res.json();
  }

  async loadSession(chatId: string) {
    const res = await fetch(`${BACKEND_CONFIG.REST_BASE_URL}/sessions/${chatId}`);
    const data = await res.json();
    return {
      session: data.session,
      turns: Array.isArray(data.turns) ? data.turns : [],
      agents: Array.isArray(data.agents) ? data.agents : [],
      logs: Array.isArray(data.logs) ? data.logs : [],
      agent_turns: Array.isArray(data.agent_turns) ? data.agent_turns : [],
      report: data.report,
    };
  }

  async deploySwarm(
    prompt: string,
    attachments: string[],
    options?: DeployOptions
  ): Promise<{ chat_id: string; turn_id?: string }> {
    const res = await fetch(`${BACKEND_CONFIG.REST_BASE_URL}/swarm/deploy`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt,
        attachments,
        workspace_root: options?.workspace_root,
        chat_id: options?.chat_id,
        orchestration_mode: options?.orchestration_mode || 'quick',
        thinking_levels: options?.thinking_levels,
        agent_models: options?.agent_models,
        router_backend: options?.router_backend,
        turn_id: options?.turn_id,
      }),
    });
    return res.json();
  }

  async runAnalyzer(
    chatId: string,
    userFeedback: string,
    routerBackend?: RouterBackend,
    analyzerConfig?: AnalyzerSettingsConfig
  ): Promise<AnalyzerReport> {
    const res = await fetch(`${BACKEND_CONFIG.REST_BASE_URL}/swarm/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        user_feedback: userFeedback,
        router_backend: routerBackend,
        orchestrator_model: analyzerConfig?.orchestrator_model,
        orchestrator_thinking_level: analyzerConfig?.orchestrator_thinking_level,
        subagent_model: analyzerConfig?.subagent_model,
        subagent_thinking_level: analyzerConfig?.subagent_thinking_level,
        enabled_subagents: analyzerConfig?.enabled_subagents,
      }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ detail: 'Analyzer request failed' }));
      throw new Error(err.detail || 'Analyzer request failed');
    }
    return res.json();
  }

  async resolveHitl(
    blockerId: string,
    agentId: string,
    resolution: { action: 'approve' | 'deny' | 'answer' | 'resume'; value?: string }
  ): Promise<void> {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(
        JSON.stringify({
          type: 'HITL_RESPONSE',
          payload: { blocker_id: blockerId, agent_id: agentId, ...resolution },
        })
      );
    } else {
      await fetch(`${BACKEND_CONFIG.REST_BASE_URL}/swarm/hitl`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ blocker_id: blockerId, agent_id: agentId, ...resolution }),
      });
    }
  }

  async cancelAgent(
    agentId: string,
    reason = 'Cancelled by user.'
  ): Promise<{ cancelled_agent_ids: string[] }> {
    const res = await fetch(`${BACKEND_CONFIG.REST_BASE_URL}/swarm/cancel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agent_id: agentId, reason }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ detail: 'Cancel request failed' }));
      throw new Error(err.detail || 'Cancel request failed');
    }
    return res.json();
  }

  async getIngestorStatus(): Promise<IngestorStatusResponse> {
    const res = await fetch(`${BACKEND_CONFIG.REST_BASE_URL}/ingestor/status`);
    if (!res.ok) throw new Error('Failed to load ingestor status');
    return res.json();
  }

  async saveIngestorConfig(
    config: Partial<IngestorConfig>
  ): Promise<{ status: string; config: IngestorConfig }> {
    const res = await fetch(`${BACKEND_CONFIG.REST_BASE_URL}/ingestor/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(config),
    });
    if (!res.ok) throw new Error('Failed to save ingestor config');
    return res.json();
  }

  async runIngestor(payload: {
    action: 'all' | 'date' | 'raw';
    date_str?: string;
    raw_text?: string;
    backend?: RouterBackend;
    model?: string;
    thinking_level?: string;
    lines_per_chunk?: number;
    include_today?: boolean;
  }): Promise<IngestorStatusResponse> {
    const res = await fetch(`${BACKEND_CONFIG.REST_BASE_URL}/ingestor/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ detail: 'Failed to start ingestor' }));
      throw new Error(err.detail || 'Failed to start ingestor');
    }
    return res.json();
  }

  async stopIngestor(): Promise<IngestorStatusResponse> {
    const res = await fetch(`${BACKEND_CONFIG.REST_BASE_URL}/ingestor/stop`, {
      method: 'POST',
    });
    if (!res.ok) throw new Error('Failed to stop ingestor');
    return res.json();
  }
}

class MockSwarmBridge implements ISwarmBridge {
  private subscribers: Set<EventSubscriber> = new Set();
  private timers: number[] = [];
  private mockWorkspaceRoot = '~/dev/local-swarm';
  private turnCounter = 0;

  private mockSessions: SessionSummary[] = [
    {
      chat_id: 'chat_98f2a1',
      title: 'Refactor Auth Middleware & JWT Rotation',
      workspace_root: '~/dev/core-api',
      overall_status: 'Success',
      total_cost_usd: 0.42,
      timestamp: '14m ago',
      chroma_status: 'Connected',
      connected_tools: ['Zsh', 'FileIO', 'ChromeCDP', 'ChromaDB'],
    },
    {
      chat_id: 'chat_31b9c4',
      title: 'Audit API Rate Limits & Caching',
      workspace_root: '~/dev/market-intel',
      overall_status: 'Failed',
      total_cost_usd: 0.19,
      timestamp: '2h ago',
      chroma_status: 'Connected',
      connected_tools: ['Zsh', 'FileIO', 'ChromeCDP', 'ChromaDB'],
    },
  ];

  connect(onEvent: EventSubscriber, onConnectionChange?: ConnectionSubscriber): () => void {
    this.subscribers.add(onEvent);
    onConnectionChange?.(true);
    return () => {
      this.subscribers.delete(onEvent);
    };
  }

  public emit(event: SwarmSocketEvent) {
    this.subscribers.forEach((cb) => cb(event));
  }

  private schedule(delayMs: number, fn: () => void) {
    const id = window.setTimeout(fn, delayMs);
    this.timers.push(id);
  }

  public clearTimers() {
    this.timers.forEach((t) => clearTimeout(t));
    this.timers = [];
  }

  async fetchConfig() {
    return {
      workspace_root: this.mockWorkspaceRoot,
      chroma_status: 'Connected' as const,
      connected_tools: ['Zsh', 'FileIO', 'ChromeCDP', 'ChromaDB'],
      default_router_backend: 'web' as RouterBackend,
      chrome_headless: false,
      default_thinking_levels: { ...DEFAULT_THINKING_LEVELS },
      default_agent_models: { ...DEFAULT_AGENT_MODELS },
      available_models: [...DEFAULT_AVAILABLE_MODELS],
    };
  }

  async setChromeHeadless(headless: boolean) {
    return { chrome_headless: headless };
  }

  async saveSettings(): Promise<void> {
    return;
  }

  async setWorkspace(workspaceRoot: string) {
    this.mockWorkspaceRoot = workspaceRoot;
    return { workspace_root: workspaceRoot };
  }

  async pickWorkspace() {
    return { cancelled: false, workspace_root: this.mockWorkspaceRoot };
  }

  async listWorkspaceFiles(query = ''): Promise<string[]> {
    const mockFiles = [
      'README.md',
      'AGENTS.md',
      'swarm_server.py',
      'swarm_gui.py',
      'pipelines/swarm_analyzer.py',
      'infrastructure/agent_loop.py',
      'swarm-widget-ui/src/App.tsx',
      'swarm-widget-ui/src/components/SwarmCanvas.tsx',
      'swarm-widget-ui/src/components/TerminalDrawer.tsx',
    ];
    const q = query.trim().toLowerCase();
    return q ? mockFiles.filter((f) => f.toLowerCase().includes(q)) : mockFiles;
  }

  async pickFiles(): Promise<{ cancelled: boolean; files: string[] }> {
    return { cancelled: false, files: ['swarm_server.py'] };
  }

  async uploadDroppedFile(filename: string) {
    return { path: `/tmp/swarm_uploads/${filename}`, filename };
  }

  async createNewSession(): Promise<SessionSummary> {
    this.clearTimers();
    this.turnCounter = 0;
    return {
      chat_id: '',
      title: 'New Chat',
      workspace_root: this.mockWorkspaceRoot,
      overall_status: 'Idle',
      total_cost_usd: 0.0,
      timestamp: 'Now',
      chroma_status: 'Connected',
      connected_tools: ['Zsh', 'FileIO', 'ChromeCDP', 'ChromaDB'],
    };
  }

  async fetchSessions(): Promise<SessionSummary[]> {
    return Promise.resolve([...this.mockSessions]);
  }

  async loadSession(chatId: string) {
    const found = this.mockSessions.find((s) => s.chat_id === chatId) || this.mockSessions[0];
    const ok = found.overall_status === 'Success';
    return Promise.resolve({
      session: found,
      turns: [
        {
          turn_id: 'turn_1',
          turn_index: 1,
          label: `1. ${found.title.slice(0, 28)}`,
          user_prompt: found.title,
          attachments: [],
          orchestration_mode: 'full' as OrchestrationMode,
          status: (ok ? 'completed' : 'failed') as 'completed' | 'failed',
          assistant_response: ok
            ? 'Refactored the auth middleware to rotate JWT signing keys cleanly and verified all 14 unit tests pass.\n\n```bash\npytest tests/auth/ -v\n# 14 passed in 0.84s\n```'
            : 'Failed while connecting to the local Redis instance (`127.0.0.1:6379`). Start Redis and re-run.',
          timestamp: found.timestamp,
          cost_usd: found.total_cost_usd,
          duration_sec: 12.4,
          root_agent_id: 'main',
        },
      ],
      agents: [
        {
          agent_id: 'main',
          parent_id: null,
          turn_id: 'turn_1',
          type: 'Main' as const,
          role_key: 'main_orchestrator',
          thinking_level: 'High',
          status: (ok ? 'completed' : 'failed') as 'completed' | 'failed',
          current_iteration: 4,
          max_iterations: 100,
          cost_usd: 0.14,
          instructions: found.title,
          dod: 'All unit tests pass and working tree is clean.',
          final_output: ok ? 'Refactored auth middleware and verified 14/14 tests.' : null,
        },
        {
          agent_id: 'sub_backend',
          parent_id: 'main',
          turn_id: 'turn_1',
          type: 'Sub' as const,
          role_key: 'sub_orchestrator',
          thinking_level: 'High',
          status: (ok ? 'completed' : 'failed') as 'completed' | 'failed',
          current_iteration: 6,
          max_iterations: 100,
          cost_usd: 0.16,
          instructions: 'Update token verification module and run pytest.',
          dod: 'pytest exits with code 0.',
          final_output: ok ? 'Token verification module patched and tested.' : null,
        },
        {
          agent_id: 'worker_x9',
          parent_id: 'sub_backend',
          turn_id: 'turn_1',
          type: 'Worker' as const,
          role_key: 'worker',
          thinking_level: 'Medium',
          status: (ok ? 'completed' : 'failed') as 'completed' | 'failed',
          current_iteration: ok ? 5 : 10,
          max_iterations: 50,
          cost_usd: 0.12,
          instructions: 'Execute pytest suite and patch JWT expiry bug.',
          dod: 'Zero test failures.',
          final_output: ok ? '14 passed in 0.84s.' : null,
          error_line: ok
            ? null
            : 'ConnectionRefusedError: [Errno 61] Connect call failed (127.0.0.1, 6379)',
        },
      ],
      logs: [
        {
          id: 'log_1',
          turn_id: 'turn_1',
          iteration: 1,
          timestamp: '13:40:02',
          agent_id: 'main',
          command_type: 'SearchDB',
          payload: '<SearchDB query="JWT auth middleware patterns" top_k="5" />',
          result_output: 'Found 3 semantic matches in AGENTS.md and skills/auth_flow.md',
        },
        {
          id: 'log_2',
          turn_id: 'turn_1',
          iteration: 2,
          timestamp: '13:40:09',
          agent_id: 'worker_x9',
          command_type: 'Zsh',
          payload: '<Zsh>pytest tests/auth/ -v</Zsh>',
          result_output: ok
            ? '=== 14 passed in 0.84s ==='
            : 'ConnectionRefusedError: [Errno 61] Connect call failed (127.0.0.1, 6379)',
          is_error: !ok,
        },
      ],
      agent_turns: [
        {
          id: 'main_iter_1',
          turn_id: 'turn_1',
          agent_id: 'main',
          iteration: 1,
          timestamp: '13:40:01',
          raw_output: 'Searching memory for auth patterns before delegating to sub_backend.',
          cost_usd: 0.04,
          thinking_sec: 2.1,
          commands_count: 1,
        },
      ],
    });
  }

  async deploySwarm(
    prompt: string,
    attachments: string[],
    options?: DeployOptions
  ): Promise<{ chat_id: string; turn_id?: string }> {
    this.clearTimers();
    this.turnCounter += 1;
    const chatId = options?.chat_id || `chat_${Math.random().toString(36).substring(2, 8)}`;
    const turnId = options?.turn_id || `turn_${this.turnCounter}`;
    const mode = options?.orchestration_mode || 'quick';
    const shortLabel = `${this.turnCounter}. ${prompt.split(/\s+/).slice(0, 5).join(' ').slice(0, 32)}`;

    this.emit({
      type: 'SESSION_UPDATED',
      payload: {
        chat_id: chatId,
        title: this.turnCounter === 1 ? prompt.slice(0, 46) + (prompt.length > 46 ? '...' : '') : undefined,
        workspace_root: options?.workspace_root || this.mockWorkspaceRoot,
        overall_status: 'Running',
      },
    });

    this.emit({
      type: 'TURN_STARTED',
      payload: {
        turn_id: turnId,
        turn_index: this.turnCounter,
        label: shortLabel,
        user_prompt: prompt,
        attachments,
        orchestration_mode: mode,
        status: 'running',
        assistant_response: '',
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        cost_usd: 0,
        root_agent_id: 'main',
      },
    });

    const roleKey = mode === 'quick' ? 'quick_chat' : 'main_orchestrator';
    const thinkingLevel = options?.thinking_levels?.[roleKey] || 'Medium';

    this.emit({
      type: 'AGENT_SPAWNED',
      payload: {
        agent_id: 'main',
        parent_id: null,
        turn_id: turnId,
        type: 'Main',
        role_key: roleKey,
        thinking_level: thinkingLevel,
        status: 'booting',
        current_iteration: 1,
        max_iterations: 100,
        cost_usd: 0.01,
        instructions: prompt,
        dod: 'Answer clearly and verify any workspace changes.',
      },
    });

    if (mode === 'quick') {
      this.schedule(700, () => {
        this.emit({
          type: 'AGENT_TURN',
          payload: {
            id: `iter_${Date.now()}_1`,
            turn_id: turnId,
            agent_id: 'main',
            iteration: 1,
            timestamp: new Date().toLocaleTimeString(),
            raw_output: `Inspecting workspace context for: "${prompt}" (attachments: ${attachments.length}).`,
            cost_usd: 0.012,
            thinking_sec: 1.4,
            commands_count: 1,
          },
        });
        this.emit({
          type: 'COMMAND_LOGGED',
          payload: {
            id: `cmd_${Date.now()}_1`,
            turn_id: turnId,
            iteration: 1,
            timestamp: new Date().toLocaleTimeString(),
            agent_id: 'main',
            command_type: 'ReadFile',
            payload: `<ReadFile path="${attachments[0] || 'README.md'}" />`,
            result_output: 'Read 142 lines cleanly.',
          },
        });
      });

      this.schedule(1600, () => {
        const reply = `Here is a direct response in **Quick Chat** mode for:\n\n> ${prompt}\n\nI checked the workspace context${attachments.length ? ` and your ${attachments.length} attached file(s)` : ''}. No extra workers were needed for this step.`;
        this.emit({
          type: 'AGENT_UPDATED',
          payload: {
            agent_id: 'main',
            turn_id: turnId,
            status: 'completed',
            current_iteration: 2,
            cost_usd: 0.02,
            final_output: reply,
          },
        });
        this.emit({
          type: 'TURN_COMPLETED',
          payload: {
            turn_id: turnId,
            status: 'completed',
            assistant_response: reply,
            duration_sec: 1.6,
          },
        });
        this.emit({
          type: 'SESSION_UPDATED',
          payload: { overall_status: 'Success', total_cost_usd: 0.02 },
        });
      });

      return Promise.resolve({ chat_id: chatId, turn_id: turnId });
    }

    // Half or Full orchestration mock
    this.schedule(900, () => {
      this.emit({
        type: 'AGENT_UPDATED',
        payload: { agent_id: 'main', turn_id: turnId, status: 'waiting', current_iteration: 2, cost_usd: 0.03 },
      });

      if (mode === 'full') {
        this.emit({
          type: 'AGENT_SPAWNED',
          payload: {
            agent_id: `sub_api_${this.turnCounter}`,
            parent_id: 'main',
            turn_id: turnId,
            type: 'Sub',
            role_key: 'sub_orchestrator',
            thinking_level: options?.thinking_levels?.sub_orchestrator || 'High',
            status: 'executing',
            current_iteration: 1,
            max_iterations: 100,
            cost_usd: 0.02,
            instructions: 'Audit backend endpoints & run checks.',
            dod: 'API integration tests pass.',
          },
        });
      }

      const workerParent = mode === 'full' ? `sub_api_${this.turnCounter}` : 'main';
      this.emit({
        type: 'AGENT_SPAWNED',
        payload: {
          agent_id: `worker_code_${this.turnCounter}`,
          parent_id: workerParent,
          turn_id: turnId,
          type: 'Worker',
          role_key: 'worker',
          thinking_level: options?.thinking_levels?.worker || 'Medium',
          status: 'executing',
          current_iteration: 1,
          max_iterations: 50,
          cost_usd: 0.02,
          instructions: 'Implement requested updates and verify build.',
          dod: 'Zero TypeScript or test errors.',
        },
      });
    });

    this.schedule(2300, () => {
      const reply = `Completed in **${mode === 'full' ? 'Full' : 'Half'} Orchestration** mode.\n\n- Delegated execution to worker agent(s)\n- Verified workspace changes with zero errors`;
      this.emit({
        type: 'AGENT_UPDATED',
        payload: {
          agent_id: `worker_code_${this.turnCounter}`,
          turn_id: turnId,
          status: 'completed',
          current_iteration: 3,
          cost_usd: 0.04,
          final_output: 'Changes applied and verified cleanly.',
        },
      });
      if (mode === 'full') {
        this.emit({
          type: 'AGENT_UPDATED',
          payload: {
            agent_id: `sub_api_${this.turnCounter}`,
            turn_id: turnId,
            status: 'completed',
            current_iteration: 2,
            cost_usd: 0.03,
            final_output: 'Sub-task verified.',
          },
        });
      }
      this.emit({
        type: 'AGENT_UPDATED',
        payload: {
          agent_id: 'main',
          turn_id: turnId,
          status: 'completed',
          current_iteration: 3,
          cost_usd: 0.05,
          final_output: reply,
        },
      });
      this.emit({
        type: 'TURN_COMPLETED',
        payload: {
          turn_id: turnId,
          status: 'completed',
          assistant_response: reply,
          duration_sec: 2.3,
        },
      });
      this.emit({
        type: 'SESSION_UPDATED',
        payload: { overall_status: 'Success', total_cost_usd: 0.12 },
      });
    });

    return Promise.resolve({ chat_id: chatId, turn_id: turnId });
  }

  async runAnalyzer(
    chatId: string,
    userFeedback: string,
    _routerBackend?: RouterBackend
  ): Promise<AnalyzerReport> {
    await new Promise((r) => setTimeout(r, 700));
    const report: AnalyzerReport = {
      chat_id: chatId || 'chat_live',
      efficiency_score: '9/10',
      bottlenecks: 'Minimal overhead; worker completed in 3 iterations.',
      recommendations: userFeedback.trim()
        ? `Incorporated feedback ("${userFeedback.trim()}") into AGENTS.md.`
        : 'Session ran cleanly with no redundant tool calls.',
      modifications: [],
      cost_usd: 0.0042,
      duration_sec: 1.4,
      user_feedback: userFeedback.trim() || undefined,
    };
    this.emit({ type: 'ANALYZER_REPORT', payload: report });
    return report;
  }

  async resolveHitl(
    blockerId: string,
    agentId: string,
    resolution: { action: 'approve' | 'deny' | 'answer' | 'resume'; value?: string }
  ): Promise<void> {
    this.emit({ type: 'HITL_RESOLVED', payload: { blocker_id: blockerId, agent_id: agentId } });
    this.emit({
      type: 'COMMAND_LOGGED',
      payload: {
        id: `cmd_${Date.now()}_res`,
        timestamp: new Date().toLocaleTimeString(),
        agent_id: agentId,
        command_type: 'HITL',
        payload: `${resolution.action}${resolution.value ? `: ${resolution.value}` : ''}`,
        result_output: resolution.action === 'deny' ? 'Denied by user.' : 'Approved by user.',
      },
    });
  }

  async cancelAgent(agentId: string, reason = 'Cancelled by user.'): Promise<{ cancelled_agent_ids: string[] }> {
    this.clearTimers();
    this.emit({
      type: 'AGENT_UPDATED',
      payload: { agent_id: agentId, status: 'failed', active_blocker: null, error_line: reason },
    });
    this.emit({ type: 'SESSION_UPDATED', payload: { overall_status: 'Failed' } });
    return { cancelled_agent_ids: [agentId] };
  }

  async getIngestorStatus(): Promise<IngestorStatusResponse> {
    return {
      running: false,
      status: 'idle',
      action: null,
      current_file: null,
      current_line: 0,
      total_lines: 0,
      chunks_processed: 0,
      added: 0,
      deleted: 0,
      cost_usd: 0,
      started_at: null,
      duration_sec: 0,
      error: null,
      logs: [],
      config: {
        backend: 'web',
        model: 'gemini-3.5-flash-lite',
        thinking_level: 'Default',
        lines_per_chunk: 150,
        include_today: false,
      },
      files: [],
      log_dir: '~/.agents/logs/moniter_data',
      db_dir: '~/.agents/db',
    };
  }

  async saveIngestorConfig(
    config: Partial<IngestorConfig>
  ): Promise<{ status: string; config: IngestorConfig }> {
    return {
      status: 'saved',
      config: {
        backend: config.backend || 'web',
        model: config.model || 'gemini-3.5-flash-lite',
        thinking_level: config.thinking_level || 'Default',
        lines_per_chunk: config.lines_per_chunk || 150,
        include_today: Boolean(config.include_today),
      },
    };
  }

  async runIngestor(): Promise<IngestorStatusResponse> {
    return this.getIngestorStatus();
  }

  async stopIngestor(): Promise<IngestorStatusResponse> {
    return this.getIngestorStatus();
  }
}

export const mockBridgeInstance = new MockSwarmBridge();
export const swarmBridge: ISwarmBridge = USE_MOCK_BRIDGE ? mockBridgeInstance : new LiveSwarmBridge();
