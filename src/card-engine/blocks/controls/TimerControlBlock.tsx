import { useEffect, useRef } from 'react';
import { Pause, Play, Zap } from 'lucide-react';

export interface TimerControlBlockProps {
  label?: string;
  intervalSec: number;
  enabled: boolean;
  tick: number;
  lastNow: string;
  accentColor?: string;
  onToggle: (nextEnabled: boolean) => void;
  onIntervalChange: (nextSec: number) => void;
  onTick: (nextTick: number, isoNow: string) => void;
}

const PRESET_SECONDS = [5, 15, 30, 60] as const;

export function TimerControlBlock({
  label,
  intervalSec,
  enabled,
  tick,
  lastNow,
  accentColor = '#0284C7',
  onToggle,
  onIntervalChange,
  onTick,
}: TimerControlBlockProps) {
  const safeSec = Number.isFinite(intervalSec) && intervalSec >= 1 ? Math.round(intervalSec) : 15;
  const tickRef = useRef(tick);
  const onTickRef = useRef(onTick);
  tickRef.current = tick;
  onTickRef.current = onTick;

  useEffect(() => {
    if (!enabled || safeSec < 1) return;
    const handle = window.setInterval(() => {
      const next = (Number.isFinite(tickRef.current) ? tickRef.current : 0) + 1;
      onTickRef.current(next, new Date().toISOString());
    }, safeSec * 1000);
    return () => window.clearInterval(handle);
  }, [enabled, safeSec]);

  const fireOnce = () => {
    const next = (Number.isFinite(tickRef.current) ? tickRef.current : 0) + 1;
    onTick(next, new Date().toISOString());
  };

  return (
    <div
      className="nodrag nopan flex flex-col gap-2 rounded-lg border border-slate-200/80 bg-slate-50/80 p-2.5 text-xs dark:border-slate-700/70 dark:bg-slate-900/60"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-medium text-slate-700 dark:text-slate-200">
          <span
            className={`inline-block h-2 w-2 rounded-full ${enabled ? 'animate-pulse' : 'opacity-40'}`}
            style={{ backgroundColor: enabled ? accentColor : '#94A3B8' }}
          />
          <span>{label || '定时触发器'}</span>
        </div>
        <span className="font-mono text-[10px] text-slate-500 dark:text-slate-400">
          #{tick} · {lastNow && lastNow !== '-' ? lastNow.slice(11, 19) : '待触发'}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-1">
        {PRESET_SECONDS.map((sec) => {
          const active = safeSec === sec;
          return (
            <button
              key={sec}
              type="button"
              onClick={() => onIntervalChange(sec)}
              className={`rounded-md border px-2 py-0.5 text-[11px] font-mono transition-colors ${
                active
                  ? 'border-sky-500 bg-sky-500/15 font-semibold text-sky-700 dark:text-sky-300'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
              }`}
            >
              {sec}s
            </button>
          );
        })}
        <input
          type="number"
          min={1}
          max={86400}
          value={safeSec}
          aria-label="定时间隔秒数"
          onChange={(e) => {
            const v = Number(e.target.value);
            if (Number.isFinite(v) && v >= 1) onIntervalChange(Math.round(v));
          }}
          className="w-14 rounded-md border border-slate-200 bg-white px-1.5 py-0.5 text-center font-mono text-[11px] text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
        />
        <span className="text-[10px] text-slate-400">秒</span>
      </div>

      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => onToggle(!enabled)}
          className={`inline-flex flex-1 items-center justify-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
            enabled
              ? 'bg-amber-500 text-white hover:bg-amber-600'
              : 'bg-sky-600 text-white hover:bg-sky-700'
          }`}
        >
          {enabled ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
          <span>{enabled ? '暂停定时' : '开始定时'}</span>
        </button>
        <button
          type="button"
          onClick={fireOnce}
          className="inline-flex items-center justify-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
        >
          <Zap className="h-3 w-3" />
          <span>触发一次</span>
        </button>
      </div>
    </div>
  );
}
