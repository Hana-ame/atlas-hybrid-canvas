/**
 * @file MediaSourcePicker.tsx
 * @description 控件统一资源选择器：支持「第三方外链 URL」与「直接上传到 S3 存储」二选一切换。
 * 当后端 ENABLE_S3_STORAGE=false 时自动隐藏上传入口，仅保留外链模式。
 */

import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { Link2, Loader2, Upload } from 'lucide-react';
import { getStorageCapabilities, uploadAssetToStorage } from '../../../core/net/storageClient';

export interface MediaSourcePickerProps {
  accept: string;           // e.g. "image/png,image/jpeg,image/webp,image/gif" or "video/mp4,video/webm,video/ogg"
  placeholder: string;
  initialUrl?: string;
  accentClass?: string;     // e.g. "bg-indigo-600 hover:bg-indigo-700"
  onApplyUrl: (url: string) => void;
  onCancel?: () => void;
}

export function MediaSourcePicker({
  accept,
  placeholder,
  initialUrl = '',
  accentClass = 'bg-indigo-600 hover:bg-indigo-700',
  onApplyUrl,
  onCancel,
}: MediaSourcePickerProps) {
  const [mode, setMode] = useState<'url' | 'upload'>('url');
  const [uploadEnabled, setUploadEnabled] = useState(false);
  const [maxBytes, setMaxBytes] = useState(50 * 1024 * 1024);
  const [urlDraft, setUrlDraft] = useState(initialUrl);
  const [uploading, setUploading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const fileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    void getStorageCapabilities().then((cap) => {
      setUploadEnabled(cap.s3UploadEnabled);
      setMaxBytes(cap.maxUploadBytes);
    });
  }, []);

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > maxBytes) {
      setErrorMsg(`文件超过 ${Math.round(maxBytes / (1024 * 1024))}MB 上限`);
      return;
    }
    setUploading(true);
    setErrorMsg('');
    try {
      const uploaded = await uploadAssetToStorage(file);
      onApplyUrl(uploaded.url);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '上传失败');
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="flex w-full max-w-[340px] flex-col gap-2">
      {uploadEnabled && (
        <div className="flex rounded-md bg-slate-200/80 dark:bg-slate-800 p-0.5 text-[11px] font-medium">
          <button
            type="button"
            onClick={() => {
              setMode('url');
              setErrorMsg('');
            }}
            className={`flex flex-1 items-center justify-center gap-1 rounded py-1 transition-colors ${
              mode === 'url'
                ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Link2 className="h-3.5 w-3.5" />
            第三方外链
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('upload');
              setErrorMsg('');
            }}
            className={`flex flex-1 items-center justify-center gap-1 rounded py-1 transition-colors ${
              mode === 'upload'
                ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Upload className="h-3.5 w-3.5" />
            直接上传 (S3)
          </button>
        </div>
      )}

      {mode === 'url' ? (
        <div className="flex items-center gap-1.5">
          <input
            type="text"
            value={urlDraft}
            placeholder={placeholder}
            onChange={(e) => setUrlDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                onApplyUrl(urlDraft.trim());
              }
            }}
            className="min-w-0 flex-1 rounded border border-slate-300 dark:border-white/15 bg-white dark:bg-slate-900/90 px-2.5 py-1.5 text-xs text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 outline-none focus:border-indigo-500"
          />
          <button
            type="button"
            onClick={() => onApplyUrl(urlDraft.trim())}
            className={`shrink-0 rounded px-2.5 py-1.5 text-xs font-medium text-white ${accentClass}`}
          >
            加载
          </button>
        </div>
      ) : (
        <div className="flex flex-col items-center gap-1.5">
          <input ref={fileRef} type="file" accept={accept} onChange={handleFileChange} className="hidden" />
          <button
            type="button"
            disabled={uploading}
            onClick={() => fileRef.current?.click()}
            className={`flex w-full items-center justify-center gap-1.5 rounded px-3 py-2 text-xs font-medium text-white disabled:opacity-60 ${accentClass}`}
          >
            {uploading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
            {uploading ? '正在上传到 S3 存储...' : '选择本地文件上传'}
          </button>
        </div>
      )}

      {onCancel && (
        <button
          type="button"
          onClick={onCancel}
          className="self-center rounded px-2 py-1 text-xs text-slate-500 dark:text-slate-400 hover:bg-slate-200/70 dark:hover:bg-white/10"
        >
          取消
        </button>
      )}
      {errorMsg && <div className="text-center text-[11px] text-rose-600">{errorMsg}</div>}
    </div>
  );
}
