import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Database,
  FileText,
  Globe,
  Loader2,
  Play,
  RefreshCw,
  Square,
  Terminal,
  Zap,
} from 'lucide-react';
import {
  AVAILABLE_THINKING_LEVELS,
  IngestorStatusResponse,
  ModelOption,
  RouterBackend,
} from '../types/swarm';
import { swarmBridge } from '../services/swarmBridge';
import { formatDuration } from '../utils/formatDuration';

interface IngestorPageProps {
  availableModels: ModelOption[];
}

export const IngestorPage: React.FC<IngestorPageProps> = ({ availableModels }) => {
  const [status, setStatus] = useState<IngestorStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Config controls
  const [backend, setBackend] = useState<RouterBackend>('web');
  const [model, setModel] = useState<string>('gemini-3.5-flash-lite');
  const [thinkingLevel, setThinkingLevel] = useState<string>('Default');
  const [linesPerChunk, setLinesPerChunk] = useState<number>(150);
  const [includeToday, setIncludeToday] = useState<boolean>(false);
  const [configInitialized, setConfigInitialized] = useState(false);

  // Direct ingestor_pipeline tab
  const [activeTab, setActiveTab] = useState<'wrapper' | 'pipeline'>('wrapper');
  const [rawTelemetry, setRawTelemetry] = useState('');

  const fetchStatus = useCallback(async () => {
    try {
      const data = await swarmBridge.getIngestorStatus();
      setStatus(data);
      setError(null);
      if (!configInitialized && data.config) {
        setBackend(data.config.backend);
        setModel(data.config.model);
        setThinkingLevel(data.config.thinking_level || 'Default');
        setLinesPerChunk(data.config.lines_per_chunk || 150);
        setIncludeToday(Boolean(data.config.include_today));
        setConfigInitialized(true);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load ingestor status');
    } finally {
      setLoading(false);
    }
  }, [configInitialized]);

  useEffect(() => {
    fetchStatus();
  }, [fetchStatus]);

  // Poll while an ingestion job is actively running
  useEffect(() => {
    if (!status?.running) return;
    const id = window.setInterval(fetchStatus, 1500);
    return () => window.clearInterval(id);
  }, [status?.running, fetchStatus]);

  // Persist config changes
  const persistConfig = (patch: Partial<{
    backend: RouterBackend;
    model: string;
    thinking_level: string;
    lines_per_chunk: number;
    include_today: boolean;
  }>) => {
    swarmBridge.saveIngestorConfig(patch).catch(() => {});
  };

  const handleRun = async (action: 'all' | 'date' | 'raw', dateStr?: string) => {
    setError(null);
    try {
      const next = await swarmBridge.runIngestor({
        action,
        date_str: dateStr,
        raw_text: action === 'raw' ? rawTelemetry : undefined,
        backend,
        model,
        thinking_level: thinkingLevel,
        lines_per_chunk: linesPerChunk,
        include_today: includeToday,
      });
      setStatus(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start ingestor');
    }
  };

  const handleStop = async () => {
    try {
      const next = await swarmBridge.stopIngestor();
      setStatus(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to stop ingestor');
    }
  };

  const isRunning = Boolean(status?.running);
  const files = status?.files || [];
  const pendingCount = files.filter((f) => f.remaining_lines > 0 && (includeToday || !f.is_today)).length;

  return (
    <div className="flex-1 overflow-y-auto px-6 py-6">
      <div className="mx-auto w-full max-w-4xl space-y-5">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Database className="h-4 w-4 text-zinc-400" />
              <h1 className="text-lg font-semibold tracking-tight text-zinc-100">
                Memory Log Ingestor
              </h1>
              {status && (
                <span
                  className={`rounded-full border px-2 py-0.5 font-mono text-[10px] uppercase ${
                    isRunning
                      ? 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                      : status.status === 'completed'
                      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                      : status.status === 'error'
                      ? 'border-rose-500/30 bg-rose-500/10 text-rose-300'
                      : 'border-zinc-800 bg-zinc-900 text-zinc-400'
                  }`}
                >
                  {status.status}
                </span>
              )}
            </div>
            <p className="mt-0.5 font-mono text-[11px] text-zinc-500">
              {status?.log_dir || '~/.agents/logs/moniter_data'} → {status?.db_dir || '~/.agents/db'}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={fetchStatus}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-[#121216] px-2.5 py-1.5 text-xs text-zinc-300 transition hover:border-zinc-700 hover:text-white"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
            {isRunning && (
              <button
                type="button"
                onClick={handleStop}
                className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-xs font-medium text-rose-300 transition hover:bg-rose-500/25"
              >
                <Square className="h-3 w-3 fill-current" />
                <span>Stop</span>
              </button>
            )}
          </div>
        </div>

        {error && (
          <div className="rounded-xl border border-rose-500/40 bg-rose-950/25 px-3.5 py-2.5 font-mono text-xs text-rose-300">
            {error}
          </div>
        )}

        {/* Configuration Card */}
        <section className="rounded-2xl border border-zinc-800/80 bg-[#121216] p-4 space-y-3">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
            Pipeline Configuration
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {/* Web vs API */}
            <div className="space-y-1">
              <label className="text-[10.5px] uppercase tracking-wide text-zinc-500">
                Router Backend
              </label>
              <div className="grid grid-cols-2 rounded-lg border border-zinc-800 bg-[#0D0D11] p-0.5">
                <button
                  type="button"
                  disabled={isRunning}
                  onClick={() => {
                    setBackend('web');
                    persistConfig({ backend: 'web' });
                  }}
                  className={`inline-flex items-center justify-center gap-1 rounded-md py-1 text-xs font-medium transition ${
                    backend === 'web'
                      ? 'bg-zinc-200 text-zinc-950'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  <Globe className="h-3 w-3" />
                  <span>Web</span>
                </button>
                <button
                  type="button"
                  disabled={isRunning}
                  onClick={() => {
                    setBackend('api');
                    persistConfig({ backend: 'api' });
                  }}
                  className={`inline-flex items-center justify-center gap-1 rounded-md py-1 text-xs font-medium transition ${
                    backend === 'api'
                      ? 'bg-zinc-200 text-zinc-950'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  <Zap className="h-3 w-3" />
                  <span>API</span>
                </button>
              </div>
            </div>

            {/* Model */}
            <div className="space-y-1">
              <label className="text-[10.5px] uppercase tracking-wide text-zinc-500">
                Model
              </label>
              <select
                disabled={isRunning}
                value={model}
                onChange={(e) => {
                  setModel(e.target.value);
                  persistConfig({ model: e.target.value });
                }}
                className="w-full rounded-lg border border-zinc-800 bg-[#0D0D11] px-2.5 py-1.5 font-mono text-xs text-zinc-100 focus:border-zinc-600 focus:outline-none disabled:opacity-50"
              >
                {availableModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </div>

            {/* Thinking Level */}
            <div className="space-y-1">
              <label className="text-[10.5px] uppercase tracking-wide text-zinc-500">
                Thinking Level
              </label>
              <select
                disabled={isRunning}
                value={thinkingLevel}
                onChange={(e) => {
                  setThinkingLevel(e.target.value);
                  persistConfig({ thinking_level: e.target.value });
                }}
                className="w-full rounded-lg border border-zinc-800 bg-[#0D0D11] px-2.5 py-1.5 text-xs text-zinc-100 focus:border-zinc-600 focus:outline-none disabled:opacity-50"
              >
                <option value="Default">Default</option>
                {AVAILABLE_THINKING_LEVELS.map((lvl) => (
                  <option key={lvl} value={lvl}>
                    {lvl}
                  </option>
                ))}
              </select>
            </div>

            {/* Lines per chunk */}
            <div className="space-y-1">
              <label className="text-[10.5px] uppercase tracking-wide text-zinc-500">
                Lines / Chunk
              </label>
              <input
                type="number"
                min={10}
                max={2000}
                step={10}
                disabled={isRunning}
                value={linesPerChunk}
                onChange={(e) => {
                  const val = Math.max(10, Math.min(2000, Number(e.target.value) || 150));
                  setLinesPerChunk(val);
                  persistConfig({ lines_per_chunk: val });
                }}
                className="w-full rounded-lg border border-zinc-800 bg-[#0D0D11] px-2.5 py-1.5 font-mono text-xs text-zinc-100 focus:border-zinc-600 focus:outline-none disabled:opacity-50"
              />
            </div>
          </div>
        </section>

        {/* Mode Switcher: log_ingestor_wrapper vs ingestor_pipeline */}
        <div className="flex items-center justify-between gap-3">
          <div className="inline-flex rounded-xl border border-zinc-800 bg-[#121216] p-0.5">
            <button
              type="button"
              onClick={() => setActiveTab('wrapper')}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                activeTab === 'wrapper'
                  ? 'bg-zinc-200 text-zinc-950'
                  : 'text-zinc-400 hover:text-zinc-100'
              }`}
            >
              Log Wrapper (Daily Logs)
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('pipeline')}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                activeTab === 'pipeline'
                  ? 'bg-zinc-200 text-zinc-950'
                  : 'text-zinc-400 hover:text-zinc-100'
              }`}
            >
              Direct Pipeline (Raw Telemetry)
            </button>
          </div>

          {activeTab === 'wrapper' && (
            <div className="flex items-center gap-3">
              <label className="flex cursor-pointer items-center gap-1.5 text-xs text-zinc-400">
                <input
                  type="checkbox"
                  disabled={isRunning}
                  checked={includeToday}
                  onChange={(e) => {
                    setIncludeToday(e.target.checked);
                    persistConfig({ include_today: e.target.checked });
                  }}
                  className="rounded border-zinc-700 bg-zinc-900 accent-zinc-200"
                />
                <span>Include today</span>
              </label>

              <button
                type="button"
                disabled={isRunning}
                onClick={() => handleRun('all')}
                className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-200 px-3 py-1.5 text-xs font-medium text-zinc-950 transition hover:bg-white disabled:cursor-not-allowed disabled:opacity-45"
              >
                {isRunning ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Play className="h-3.5 w-3.5 fill-current" />
                )}
                <span>
                  Run All Unprocessed{pendingCount > 0 ? ` (${pendingCount})` : ''}
                </span>
              </button>
            </div>
          )}
        </div>

        {/* Active Tab Content */}
        {activeTab === 'wrapper' ? (
          <section className="rounded-2xl border border-zinc-800/80 bg-[#121216] overflow-hidden">
            {files.length === 0 ? (
              <div className="px-6 py-10 text-center">
                <FileText className="mx-auto h-5 w-5 text-zinc-600" />
                <p className="mt-2 text-xs text-zinc-500">
                  No daily <span className="font-mono">activity.log</span> files found in{' '}
                  <span className="font-mono">{status?.log_dir}</span>.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-zinc-800/70">
                {files.map((file) => {
                  const pct =
                    file.total_lines > 0
                      ? Math.round((file.processed_lines / file.total_lines) * 100)
                      : 100;
                  const isActiveFile = isRunning && status?.current_file === file.log_key;

                  return (
                    <div
                      key={file.log_key}
                      className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs font-medium text-zinc-200">
                            {file.date}
                          </span>
                          {file.is_today && (
                            <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
                              today
                            </span>
                          )}
                          {file.status === 'completed' ? (
                            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400/80" />
                          ) : isActiveFile ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-300" />
                          ) : null}
                        </div>
                        <div className="mt-1 flex items-center gap-2">
                          <div className="h-1.5 w-36 overflow-hidden rounded-full bg-zinc-800">
                            <div
                              className={`h-full rounded-full transition-all ${
                                file.status === 'completed' ? 'bg-emerald-400/80' : 'bg-zinc-300'
                              }`}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                          <span className="font-mono text-[10.5px] text-zinc-500">
                            {file.processed_lines.toLocaleString()} / {file.total_lines.toLocaleString()} lines ({pct}%)
                          </span>
                        </div>
                      </div>

                      <button
                        type="button"
                        disabled={isRunning || file.remaining_lines === 0}
                        onClick={() => handleRun('date', file.date)}
                        className="inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-[#0D0D11] px-2.5 py-1 text-[11px] font-medium text-zinc-300 transition hover:border-zinc-600 hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        <Play className="h-3 w-3" />
                        <span>{file.remaining_lines === 0 ? 'Done' : 'Ingest'}</span>
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        ) : (
          <section className="rounded-2xl border border-zinc-800/80 bg-[#121216] p-4 space-y-3">
            <p className="text-xs text-zinc-400">
              Run <span className="font-mono text-zinc-200">ingestor_pipeline.process_telemetry()</span> directly on a raw telemetry snippet (Phase 1 extraction → ChromaDB semantic lookup → Phase 2 synthesis &amp; commit).
            </p>
            <textarea
              rows={7}
              value={rawTelemetry}
              onChange={(e) => setRawTelemetry(e.target.value)}
              placeholder="Paste raw or scrubbed telemetry lines here..."
              className="w-full rounded-xl border border-zinc-800 bg-[#0D0D11] p-3 font-mono text-xs text-zinc-100 placeholder-zinc-600 focus:border-zinc-600 focus:outline-none"
            />
            <div className="flex justify-end">
              <button
                type="button"
                disabled={isRunning || !rawTelemetry.trim()}
                onClick={() => handleRun('raw')}
                className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-200 px-3.5 py-1.5 text-xs font-medium text-zinc-950 transition hover:bg-white disabled:cursor-not-allowed disabled:opacity-45"
              >
                {isRunning ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Play className="h-3.5 w-3.5 fill-current" />
                )}
                <span>Run Direct Pipeline</span>
              </button>
            </div>
          </section>
        )}

        {/* Live Run Telemetry & Logs */}
        {status && (status.logs.length > 0 || isRunning || status.chunks_processed > 0) && (
          <section className="rounded-2xl border border-zinc-800/80 bg-[#121216] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Terminal className="h-3.5 w-3.5 text-zinc-400" />
                <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                  Run Output
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] text-zinc-400">
                <span className="inline-flex items-center gap-1">
                  <Clock className="h-3 w-3 text-zinc-500" />
                  {formatDuration(status.duration_sec)}
                </span>
                <span>Chunks: {status.chunks_processed}</span>
                <span className="text-emerald-400/90">+{status.added}</span>
                <span className="text-rose-400/90">-{status.deleted}</span>
                <span>${status.cost_usd.toFixed(4)}</span>
              </div>
            </div>

            <div className="max-h-64 overflow-y-auto rounded-xl border border-zinc-800/70 bg-[#09090C] p-3 font-mono text-[11px] space-y-1">
              {status.logs.map((entry, idx) => (
                <div
                  key={idx}
                  className={
                    entry.level === 'error'
                      ? 'text-rose-300'
                      : entry.level === 'warning'
                      ? 'text-amber-300'
                      : entry.level === 'success'
                      ? 'text-emerald-300'
                      : 'text-zinc-300'
                  }
                >
                  <span className="mr-2 text-zinc-600">{entry.timestamp}</span>
                  <span>{entry.message}</span>
                </div>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
};
