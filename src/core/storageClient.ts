/**
 * @file storageClient.ts
 * @description 前端画布文件上传客户端：探测后端是否启用 S3Proxy 上传接口，并执行二进制直传。
 */

import { proxyHeaders } from './apiClient';

export interface StorageCapabilities {
  s3UploadEnabled: boolean;
  thirdPartyProxyEnabled: boolean;
  maxUploadBytes: number;
  allowedMimeTypes: string[];
}

const EXT_TO_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  mp4: 'video/mp4',
  webm: 'video/webm',
  ogv: 'video/ogg',
  ogg: 'video/ogg',
  pdf: 'application/pdf',
};

export function inferFileMime(file: Pick<File, 'name' | 'type'>): string {
  if (file.type && file.type.trim()) return file.type.trim().toLowerCase();
  const ext = (file.name || '').split('.').pop()?.toLowerCase() || '';
  return EXT_TO_MIME[ext] || 'application/octet-stream';
}

let cachedStatus: Promise<StorageCapabilities> | null = null;

export function getStorageCapabilities(forceRefresh = false): Promise<StorageCapabilities> {
  if (!cachedStatus || forceRefresh) {
    cachedStatus = fetch('/api/storage/status', { credentials: 'same-origin' })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as Partial<StorageCapabilities>;
        return {
          s3UploadEnabled: Boolean(data.s3UploadEnabled),
          thirdPartyProxyEnabled: Boolean(data.thirdPartyProxyEnabled),
          maxUploadBytes: Number(data.maxUploadBytes) || 50 * 1024 * 1024,
          allowedMimeTypes: Array.isArray(data.allowedMimeTypes) ? data.allowedMimeTypes : [],
        };
      })
      .catch(() => ({
        s3UploadEnabled: false,
        thirdPartyProxyEnabled: false,
        maxUploadBytes: 50 * 1024 * 1024,
        allowedMimeTypes: [],
      }));
  }
  return cachedStatus;
}

export async function uploadAssetToStorage(file: File): Promise<{ url: string; key: string; contentType: string }> {
  const contentType = inferFileMime(file);
  const res = await fetch('/api/storage/upload', {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      ...proxyHeaders(),
      'Content-Type': contentType,
      'X-File-Name': encodeURIComponent(file.name || 'asset'),
    },
    body: file,
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    url?: string;
    key?: string;
    contentType?: string;
    error?: string;
  };
  if (!res.ok || !data.ok || !data.url) {
    throw new Error(data.error || `上传失败（HTTP ${res.status}）`);
  }
  return { url: data.url, key: data.key || '', contentType: data.contentType || contentType };
}
