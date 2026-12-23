/**
 * @file PiAgentConfigPanel.tsx
 * @description PiAgentBlock 折叠配置面板（地址、API Key 与停止条件）。
 */
import {
  SESSION_LLM_ENV_STORAGE,
  SESSION_LLM_KEY_STORAGE,
  scopedSessionKey,
  writeSessionValue,
} from './piAgentHelpers';

export interface PiAgentConfigPanelProps {
  mode: 'public' | 'admin';
  baseDraft: string;
  normalizedOrigin: string;
  sessionAdminKeyStorage: string;
  adminKey: string;
  llmApiKeyEnv: string;
  llmApiKey: string;
  maxTurns: string;
  maxDurationSec: string;
  stopRegex: string;
  autoApproveUi: boolean;
  onChangeBaseDraft: (v: string) => void;
  onCommitBaseUrl: (v: string) => void;
  onChangeAdminKey: (v: string) => void;
  onChangeLlmApiKeyEnv: (v: string) => void;
  onChangeLlmApiKey: (v: string) => void;
  onChangeMaxTurns: (v: string) => void;
  onChangeMaxDurationSec: (v: string) => void;
  onChangeStopRegex: (v: string) => void;
  onChangeAutoApproveUi: (v: boolean) => void;
}

export function PiAgentConfigPanel({
  mode,
  baseDraft,
  normalizedOrigin,
  sessionAdminKeyStorage,
  adminKey,
  llmApiKeyEnv,
  llmApiKey,
  maxTurns,
  maxDurationSec,
  stopRegex,
  autoApproveUi,
  onChangeBaseDraft,
  onCommitBaseUrl,
  onChangeAdminKey,
  onChangeLlmApiKeyEnv,
  onChangeLlmApiKey,
  onChangeMaxTurns,
  onChangeMaxDurationSec,
  onChangeStopRegex,
  onChangeAutoApproveUi,
}: PiAgentConfigPanelProps) {
  return (
    <div className="space-y-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50/90 dark:bg-slate-900/80 p-2 text-[10px]">
      <input
        type="text"
        value={baseDraft}
        onChange={(e) => onChangeBaseDraft(e.target.value)}
        onBlur={() => onCommitBaseUrl(baseDraft)}
        placeholder="pi-runner 地址（留空默认同源 /pi/*）"
        className="w-full rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 font-mono outline-none"
      />
      {mode === 'admin' && (
        <>
          <input
            type="password"
            value={adminKey}
            onChange={(e) => {
              onChangeAdminKey(e.target.value);
              if (normalizedOrigin) {
                writeSessionValue(scopedSessionKey(sessionAdminKeyStorage, normalizedOrigin), e.target.value);
              }
            }}
            placeholder="PI_ADMIN_KEY（仅存 sessionStorage，与会话页共享）"
            className="w-full rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 font-mono outline-none"
          />
          <div role="group" aria-label="LLM Key 环境变量" className="flex flex-wrap gap-1">
            {[
              'DEEPSEEK_API_KEY',
              'OPENAI_API_KEY',
              'ANTHROPIC_API_KEY',
              'GEMINI_API_KEY',
              'OPENROUTER_API_KEY',
            ].map((envName) => {
              const active = llmApiKeyEnv === envName;
              return (
                <button
                  key={envName}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    onChangeLlmApiKeyEnv(envName);
                    if (normalizedOrigin) {
                      writeSessionValue(scopedSessionKey(SESSION_LLM_ENV_STORAGE, normalizedOrigin), envName);
                    }
                  }}
                  className={`rounded border px-1 py-0.5 font-mono text-[10px] transition-colors ${
                    active
                      ? 'border-blue-500 bg-blue-600 text-white'
                      : 'border-slate-300 bg-white text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300 dark:hover:bg-slate-800'
                  }`}
                >
                  {envName.replace(/_API_KEY$/, '')}
                </button>
              );
            })}
          </div>
          <div className="flex gap-1">
            <input
              type="password"
              value={llmApiKey}
              onChange={(e) => {
                onChangeLlmApiKey(e.target.value);
                if (normalizedOrigin) {
                  writeSessionValue(scopedSessionKey(SESSION_LLM_KEY_STORAGE, normalizedOrigin), e.target.value);
                }
              }}
              placeholder="可选 LLM Key"
              className="min-w-0 flex-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-1.5 py-1 font-mono outline-none"
            />
          </div>
          <div className="grid grid-cols-3 gap-1">
            <input
              type="number"
              min={0}
              value={maxTurns}
              onChange={(e) => onChangeMaxTurns(e.target.value)}
              placeholder="最大轮数"
              className="rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-1.5 py-1 outline-none"
            />
            <input
              type="number"
              min={0}
              value={maxDurationSec}
              onChange={(e) => onChangeMaxDurationSec(e.target.value)}
              placeholder="超时(秒)"
              className="rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-1.5 py-1 outline-none"
            />
            <input
              type="text"
              value={stopRegex}
              onChange={(e) => onChangeStopRegex(e.target.value)}
              placeholder="停止正则"
              className="rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-1.5 py-1 font-mono outline-none"
            />
          </div>
          <label className="inline-flex cursor-pointer items-center gap-1 text-slate-600 dark:text-slate-300">
            <input
              type="checkbox"
              checked={autoApproveUi}
              onChange={(e) => onChangeAutoApproveUi(e.target.checked)}
            />
            无人值守自动放行
          </label>
        </>
      )}
    </div>
  );
}
