export type AgentType = 'Main' | 'Sub' | 'Worker';

export type AgentRoleKey = 'main_orchestrator' | 'sub_orchestrator' | 'worker' | 'quick_chat';

export type OrchestrationMode = 'quick' | 'half' | 'full';

export type RouterBackend = 'web' | 'api';

export type ThinkingLevel = 'Low' | 'Medium' | 'High' | 'Extra High';

export interface ThinkingLevelsConfig {
  quick_chat: ThinkingLevel;
  main_orchestrator: ThinkingLevel;
  sub_orchestrator: ThinkingLevel;
  worker: ThinkingLevel;
}

export const DEFAULT_THINKING_LEVELS: ThinkingLevelsConfig = {
  quick_chat: 'Medium',
  main_orchestrator: 'High',
  sub_orchestrator: 'High',
  worker: 'Medium',
};

export const AVAILABLE_THINKING_LEVELS: ThinkingLevel[] = [
  'Low',
  'Medium',
  'High',
  'Extra High',
];

export interface ModelOption {
  id: string;
  label: string;
  short_label: string;
}

export interface AgentModelsConfig {
  quick_chat: string;
  main_orchestrator: string;
  sub_orchestrator: string;
  worker: string;
}

export const DEFAULT_AGENT_MODELS: AgentModelsConfig = {
  quick_chat: 'gemini-4-hydrogen',
  main_orchestrator: 'gemini-4-hydrogen',
  sub_orchestrator: 'gemini-4-hydrogen',
  worker: 'gemini-4-hydrogen',
};

export const DEFAULT_AVAILABLE_MODELS: ModelOption[] = [
  { id: 'gemini-4-argon', label: 'Gemini 4 Argon', short_label: 'Argon' },
  { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon', short_label: 'Carbon' },
  { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', short_label: 'Hydrogen' },
  { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', short_label: '3.8 Flash' },
  { id: 'gemini-3.7-flash', label: 'Gemini 3.7 Flash', short_label: '3.7 Flash' },
  { id: 'gemini-3.6-flash', label: 'Gemini 3.6 Flash', short_label: '3.6 Flash' },
  { id: 'gemini-3.5-flash', label: 'Gemini 3.5 Flash', short_label: '3.5 Flash' },
  { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash Lite', short_label: '3.5 Lite' },
  { id: 'gemini-3.1-pro-preview', label: 'Gemini 3.1 Pro', short_label: '3.1 Pro' },
  { id: 'gemini-3.1-flash-lite', label: 'Gemini 3.1 Flash Lite', short_label: '3.1 Lite' },
  { id: 'gemini-3-flash-preview', label: 'Gemini 3 Flash', short_label: '3 Flash' },
];

export type AgentStatus =
  | 'booting'
  | 'executing'
  | 'waiting'
  | 'completed'
  | 'failed';

export type BlockerType = 'Security' | 'Question' | 'Action';

export interface AgentNodeData extends Record<string, unknown> {
  agent_id: string;
  parent_id: string | null;
  turn_id?: string;
  type: AgentType;
  role_key?: string;
  model?: string;
  thinking_level?: string;
  status: AgentStatus;
  current_iteration: number;
  max_iterations: number;
  cost_usd: number;
  instructions: string;
  dod: string;
  final_output?: string | null;
  active_blocker?: HITLBlocker | null;
  error_line?: string | null;
}

export interface AgentIterationEvent {
  id: string;
  turn_id?: string;
  agent_id: string;
  iteration: number;
  timestamp: string;
  raw_output: string;
  cost_usd: number;
  thinking_sec: number;
  commands_count: number;
  input_tokens?: number;
  output_tokens?: number;
  thinking_tokens?: number;
  total_tokens?: number;
}

export interface CommandEvent {
  id: string;
  turn_id?: string;
  iteration?: number;
  timestamp: string;
  agent_id: string;
  command_type: string;
  attributes?: Record<string, string>;
  payload: string;
  result_output?: string;
  is_error?: boolean;
}

export interface ChatTurn {
  turn_id: string;
  turn_index: number;
  label: string;
  user_prompt: string;
  attachments: string[];
  orchestration_mode: OrchestrationMode;
  router_backend?: RouterBackend;
  status: 'running' | 'completed' | 'failed';
  assistant_response: string;
  assistant_summary?: string;
  timestamp: string;
  cost_usd: number;
  duration_sec?: number;
  root_agent_id?: string;
}

export interface HITLBlocker {
  blocker_id: string;
  agent_id: string;
  blocker_type: BlockerType;
  prompt_text: string;
  command_preview?: string;
  options?: string[];
  timestamp: string;
}

export interface SessionSummary {
  chat_id: string;
  title: string;
  workspace_root: string;
  overall_status: 'Running' | 'Success' | 'Failed' | 'Idle';
  total_cost_usd: number;
  timestamp: string;
  chroma_status: 'Connected' | 'Indexing' | 'Offline';
  connected_tools: string[];
}

export interface AnalyzerModification {
  type: 'UpdateAgentsMd' | 'UpsertSkill';
  target_file: string;
  summary: string;
  content: string;
}

export interface AnalyzerReport {
  chat_id: string;
  efficiency_score: string;
  bottlenecks: string;
  recommendations: string;
  modifications: AnalyzerModification[];
  cost_usd: number;
  duration_sec: number;
  user_feedback?: string;
}

export type SwarmSocketEvent =
  | { type: 'SESSION_UPDATED'; payload: Partial<SessionSummary> }
  | { type: 'TURN_STARTED'; payload: ChatTurn }
  | {
      type: 'TURN_COMPLETED';
      payload: {
        turn_id: string;
        status: 'completed' | 'failed';
        assistant_response: string;
        assistant_summary?: string;
        duration_sec?: number;
      };
    }
  | { type: 'AGENT_SPAWNED'; payload: AgentNodeData }
  | { type: 'AGENT_UPDATED'; payload: Partial<AgentNodeData> & { agent_id: string } }
  | { type: 'AGENT_TURN'; payload: AgentIterationEvent }
  | { type: 'COMMAND_LOGGED'; payload: CommandEvent }
  | { type: 'HITL_REQUIRED'; payload: HITLBlocker }
  | { type: 'HITL_RESOLVED'; payload: { blocker_id: string; agent_id: string } }
  | { type: 'ANALYZER_REPORT'; payload: AnalyzerReport };
