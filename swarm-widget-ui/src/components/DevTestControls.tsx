import React from 'react';
import { mockBridgeInstance, USE_MOCK_BRIDGE } from '../services/swarmBridge';

export const DevTestControls: React.FC = () => {
  if (!USE_MOCK_BRIDGE) return null;

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800/80 bg-[#0E0E12] px-3 py-1 font-mono text-[10px] text-zinc-500">
      <span>MOCK MODE</span>
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() =>
            mockBridgeInstance.emit({
              type: 'HITL_REQUIRED',
              payload: {
                blocker_id: `blk_q_${Date.now()}`,
                agent_id: 'main',
                blocker_type: 'Question',
                prompt_text: 'Which state library should we target?',
                options: ['Zustand', 'Redux', 'Context'],
                timestamp: new Date().toLocaleTimeString(),
              },
            })
          }
          className="rounded border border-zinc-800 bg-zinc-900 px-2 py-0.5 text-zinc-400 hover:border-zinc-700 hover:text-zinc-100"
        >
          +Question
        </button>
        <button
          type="button"
          onClick={() =>
            mockBridgeInstance.emit({
              type: 'HITL_REQUIRED',
              payload: {
                blocker_id: `blk_sec_${Date.now()}`,
                agent_id: 'main',
                blocker_type: 'Security',
                prompt_text: 'Approve shell command execution?',
                command_preview: 'rm -rf ./tmp_cache && npm run build',
                timestamp: new Date().toLocaleTimeString(),
              },
            })
          }
          className="rounded border border-zinc-800 bg-zinc-900 px-2 py-0.5 text-zinc-400 hover:border-zinc-700 hover:text-zinc-100"
        >
          +Approval
        </button>
      </div>
    </div>
  );
};
