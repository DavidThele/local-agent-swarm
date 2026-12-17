import React, { useMemo, useState } from 'react';
import {
  Clock,
  FolderGit2,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
} from 'lucide-react';
import { SessionSummary } from '../types/swarm';

interface HistoryPageProps {
  sessions: SessionSummary[];
  activeChatId: string;
  onSelectSession: (chatId: string) => void;
  onCreateNewSession: () => void;
  onRefreshSessions: () => void;
}

export const HistoryPage: React.FC<HistoryPageProps> = ({
  sessions,
  activeChatId,
  onSelectSession,
  onCreateNewSession,
  onRefreshSessions,
}) => {
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return sessions;
    return sessions.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        s.chat_id.toLowerCase().includes(q) ||
        (s.workspace_root || '').toLowerCase().includes(q)
    );
  }, [sessions, query]);

  return (
    <div className="flex-1 overflow-y-auto px-6 py-6">
      <div className="mx-auto w-full max-w-4xl space-y-5">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold tracking-tight text-zinc-100">
              Chat History
            </h1>
            <p className="mt-0.5 text-xs text-zinc-500">
              {sessions.length} saved {sessions.length === 1 ? 'session' : 'sessions'}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onRefreshSessions}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-[#121216] px-2.5 py-1.5 text-xs text-zinc-300 transition hover:border-zinc-700 hover:text-white"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Refresh</span>
            </button>
            <button
              type="button"
              onClick={onCreateNewSession}
              className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-200 px-3 py-1.5 text-xs font-medium text-zinc-950 transition hover:bg-white"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>New Chat</span>
            </button>
          </div>
        </div>

        {/* Search */}
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by title, chat ID, or workspace..."
            className="w-full rounded-xl border border-zinc-800 bg-[#121216] py-2 pl-9 pr-3 text-xs text-zinc-100 placeholder-zinc-500 focus:border-zinc-600 focus:outline-none"
          />
        </div>

        {/* Sessions List */}
        {filtered.length === 0 ? (
          <div className="rounded-2xl border border-zinc-800/80 bg-[#121216] px-6 py-12 text-center">
            <MessageSquare className="mx-auto h-6 w-6 text-zinc-600" />
            <p className="mt-2 text-xs text-zinc-400">
              {sessions.length === 0
                ? 'No chat sessions recorded yet.'
                : 'No sessions match your search.'}
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            {filtered.map((s) => {
              const isActive = s.chat_id === activeChatId;
              const statusTone =
                s.overall_status === 'Success'
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                  : s.overall_status === 'Failed'
                  ? 'border-rose-500/30 bg-rose-500/10 text-rose-300'
                  : s.overall_status === 'Running'
                  ? 'border-amber-500/30 bg-amber-500/10 text-amber-300'
                  : 'border-zinc-800 bg-zinc-900 text-zinc-400';

              return (
                <button
                  key={s.chat_id}
                  type="button"
                  onClick={() => onSelectSession(s.chat_id)}
                  className={`flex w-full items-center justify-between gap-4 rounded-xl border px-4 py-3 text-left transition ${
                    isActive
                      ? 'border-zinc-600 bg-[#18181F]'
                      : 'border-zinc-800/80 bg-[#121216] hover:border-zinc-700 hover:bg-[#16161C]'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-medium text-zinc-100">
                        {s.title}
                      </span>
                      <span
                        className={`shrink-0 rounded-full border px-2 py-0.5 font-mono text-[10px] ${statusTone}`}
                      >
                        {s.overall_status}
                      </span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-3 font-mono text-[11px] text-zinc-500">
                      <span className="inline-flex items-center gap-1">
                        <Clock className="h-3 w-3" />
                        {s.timestamp}
                      </span>
                      {s.workspace_root && (
                        <span className="inline-flex max-w-[340px] items-center gap-1 truncate">
                          <FolderGit2 className="h-3 w-3 shrink-0" />
                          <span className="truncate">{s.workspace_root}</span>
                        </span>
                      )}
                      <span className="truncate text-zinc-600">{s.chat_id}</span>
                    </div>
                  </div>

                  <div className="shrink-0 text-right font-mono text-xs text-zinc-400">
                    ${s.total_cost_usd.toFixed(3)}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
