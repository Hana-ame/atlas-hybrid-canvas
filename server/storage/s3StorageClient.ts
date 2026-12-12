/**
 * @file s3StorageClient.ts
 * @description 零依赖 AWS SigV4 S3 客户端（面向本地/内网 s3-proxy，默认单 Bucket + Path 前缀）。
 * 安全加固：
 * - ensureBucket 并发去重（防首请求竞态）；
 * - getObject 强制流式字节上限（防上游超大文件 OOM）；
 * - Range 头严格单区间校验（防头注入与多区间异常）。
 */

import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';

export interface S3ClientConfig {
  endpoint: string; // e.g. http://127.0.0.1:9000
  region: string;   // default us-east-1
  bucket: string;   // default atlas
  accessKey: string;
  secretKey: string;
  timeoutMs?: number;
  maxResponseBytes?: number;
}

export interface S3GetResult {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
}

export interface S3StreamResult {
  status: number;
  headers: Record<string, string>;
  stream: http.IncomingMessage;
  abort: () => void;
}

const SAFE_SINGLE_RANGE_RE = /^bytes=(\d+-\d*|\d*-\d+)$/;

export function sanitizeSingleRangeHeader(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!SAFE_SINGLE_RANGE_RE.test(trimmed)) return undefined;
  return trimmed;
}

function sha256Hex(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function hmac(key: Buffer | string, data: string): Buffer {
  return crypto.createHmac('sha256', key).update(data, 'utf8').digest();
}

function encodeS3Path(rawPath: string): string {
  return rawPath
    .split('/')
    .map((seg) => encodeURIComponent(seg).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase()))
    .join('/');
}

function formatAmzDate(date: Date): { amzDate: string; dateStamp: string } {
  const iso = date.toISOString().replace(/[:-]|\.\d{3}/g, '');
  return { amzDate: iso, dateStamp: iso.slice(0, 8) };
}

export class S3StorageClient {
  private readonly endpointUrl: URL;
  private readonly region: string;
  private readonly bucket: string;
  private readonly accessKey: string;
  private readonly secretKey: string;
  private readonly timeoutMs: number;
  private readonly maxResponseBytes: number;
  private bucketReady = false;
  private ensureBucketInFlight: Promise<void> | null = null;

  constructor(cfg: S3ClientConfig) {
    this.endpointUrl = new URL(cfg.endpoint.replace(/\/+$/, ''));
    this.region = (cfg.region || 'us-east-1').trim();
    this.bucket = (cfg.bucket || 'atlas').trim();
    this.accessKey = cfg.accessKey;
    this.secretKey = cfg.secretKey;
    this.timeoutMs = cfg.timeoutMs ?? 30_000;
    this.maxResponseBytes = cfg.maxResponseBytes ?? 55 * 1024 * 1024;
  }

  private signHeaders(
    method: string,
    canonicalUri: string,
    canonicalQuery: string,
    extraHeaders: Record<string, string>,
    payloadHash: string
  ): Record<string, string> {
    const { amzDate, dateStamp } = formatAmzDate(new Date());
    const host = this.endpointUrl.host;
    const baseHeaders: Record<string, string> = {
      host,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
    };
    for (const [k, v] of Object.entries(extraHeaders)) {
      if (v !== undefined && v !== '' && !/[\r\n\0]/.test(k) && !/[\r\n\0]/.test(v)) {
        baseHeaders[k.toLowerCase()] = v.trim();
      }
    }

    const sortedKeys = Object.keys(baseHeaders).sort();
    const canonicalHeaders = sortedKeys.map((k) => `${k}:${baseHeaders[k]}\n`).join('');
    const signedHeaders = sortedKeys.join(';');
    const canonicalRequest = [
      method.toUpperCase(),
      canonicalUri,
      canonicalQuery,
      canonicalHeaders,
      signedHeaders,
      payloadHash,
    ].join('\n');

    const scope = `${dateStamp}/${this.region}/s3/aws4_request`;
    const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n');

    const kDate = hmac(`AWS4${this.secretKey}`, dateStamp);
    const kRegion = hmac(kDate, this.region);
    const kService = hmac(kRegion, 's3');
    const kSigning = hmac(kService, 'aws4_request');
    const signature = crypto.createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');

    return {
      ...baseHeaders,
      authorization: `AWS4-HMAC-SHA256 Credential=${this.accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    };
  }

  private request(
    method: string,
    keyPath: string,
    queryParams: Record<string, string> = {},
    extraHeaders: Record<string, string> = {},
    body?: Buffer
  ): Promise<S3GetResult> {
    const cleanKey = keyPath.replace(/^\/+/, '');
    const canonicalUri = cleanKey
      ? `/${encodeS3Path(this.bucket)}/${encodeS3Path(cleanKey)}`
      : `/${encodeS3Path(this.bucket)}`;

    const qKeys = Object.keys(queryParams).sort();
    const canonicalQuery = qKeys
      .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(queryParams[k])}`)
      .join('&');

    const payloadBuf = body ?? Buffer.alloc(0);
    const payloadHash = sha256Hex(payloadBuf);
    const signed = this.signHeaders(method, canonicalUri, canonicalQuery, extraHeaders, payloadHash);
    if (payloadBuf.byteLength > 0) {
      signed['content-length'] = String(payloadBuf.byteLength);
    }

    const isHttps = this.endpointUrl.protocol === 'https:';
    const port = this.endpointUrl.port ? Number(this.endpointUrl.port) : isHttps ? 443 : 80;
    const reqPath = canonicalQuery ? `${canonicalUri}?${canonicalQuery}` : canonicalUri;

    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (err: Error | null, res?: S3GetResult) => {
        if (settled) return;
        settled = true;
        if (err) reject(err);
        else resolve(res!);
      };

      const reqFn = isHttps ? https.request : http.request;
      const req = reqFn(
        {
          hostname: this.endpointUrl.hostname,
          port,
          method: method.toUpperCase(),
          path: reqPath,
          headers: signed,
          timeout: this.timeoutMs,
        },
        (res) => {
          const declaredLen = Number(res.headers['content-length'] || 0);
          if (Number.isFinite(declaredLen) && declaredLen > this.maxResponseBytes) {
            res.destroy();
            done(new Error('S3 object exceeds max response bytes'));
            return;
          }
          const chunks: Buffer[] = [];
          let total = 0;
          res.on('data', (c: Buffer) => {
            total += c.byteLength;
            if (total > this.maxResponseBytes) {
              res.destroy();
              done(new Error('S3 object exceeds max response bytes'));
              return;
            }
            chunks.push(c);
          });
          res.on('end', () => {
            const headers: Record<string, string> = {};
            for (const [k, v] of Object.entries(res.headers)) {
              if (v !== undefined) headers[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : v;
            }
            done(null, {
              status: res.statusCode ?? 502,
              headers,
              body: Buffer.concat(chunks, total),
            });
          });
          res.on('error', (err) => done(err));
        }
      );
      req.on('timeout', () => req.destroy(new Error('S3 request timeout')));
      req.on('error', (err) => done(err));
      if (payloadBuf.byteLength > 0) req.write(payloadBuf);
      req.end();
    });
  }

  async ensureBucket(): Promise<void> {
    if (this.bucketReady) return;
    if (this.ensureBucketInFlight) return this.ensureBucketInFlight;
    this.ensureBucketInFlight = (async () => {
      try {
        const head = await this.request('HEAD', '');
        if (head.status === 200) {
          this.bucketReady = true;
          return;
        }
        const created = await this.request('PUT', '');
        if (created.status === 200 || created.status === 409) {
          this.bucketReady = true;
          return;
        }
        throw new Error(`Failed to ensure bucket "${this.bucket}": HTTP ${created.status}`);
      } finally {
        this.ensureBucketInFlight = null;
      }
    })();
    return this.ensureBucketInFlight;
  }

  async putObject(
    key: string,
    body: Buffer,
    contentType: string,
    opts?: { ifMatch?: string; ifNoneMatch?: string }
  ): Promise<{ etag: string; conflict?: boolean }> {
    await this.ensureBucket();
    const headers: Record<string, string> = { 'content-type': contentType };
    if (opts?.ifMatch) headers['if-match'] = opts.ifMatch;
    if (opts?.ifNoneMatch) headers['if-none-match'] = opts.ifNoneMatch;
    const res = await this.request('PUT', key, {}, headers, body);
    if (res.status === 412) {
      return { etag: '', conflict: true };
    }
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`S3 PutObject failed: HTTP ${res.status} ${res.body.toString('utf8').slice(0, 200)}`);
    }
    return { etag: res.headers['etag'] || '' };
  }

  async getObject(key: string, range?: string): Promise<S3GetResult> {
    await this.ensureBucket();
    const safeRange = sanitizeSingleRangeHeader(range);
    const extra: Record<string, string> = {};
    if (safeRange) extra['range'] = safeRange;
    return this.request('GET', key, {}, extra);
  }

  async getObjectStream(key: string, range?: string): Promise<S3StreamResult> {
    await this.ensureBucket();
    const safeRange = sanitizeSingleRangeHeader(range);
    const extraHeaders: Record<string, string> = {};
    if (safeRange) extraHeaders['range'] = safeRange;

    const cleanKey = key.replace(/^\/+/, '');
    const canonicalUri = cleanKey
      ? `/${encodeS3Path(this.bucket)}/${encodeS3Path(cleanKey)}`
      : `/${encodeS3Path(this.bucket)}`;
    const payloadHash = sha256Hex(Buffer.alloc(0));
    const signed = this.signHeaders('GET', canonicalUri, '', extraHeaders, payloadHash);
    const isHttps = this.endpointUrl.protocol === 'https:';
    const port = this.endpointUrl.port ? Number(this.endpointUrl.port) : isHttps ? 443 : 80;

    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (err: Error | null, res?: S3StreamResult) => {
        if (settled) return;
        settled = true;
        if (err) reject(err);
        else resolve(res!);
      };
      const reqFn = isHttps ? https.request : http.request;
      const req = reqFn(
        {
          hostname: this.endpointUrl.hostname,
          port,
          method: 'GET',
          path: canonicalUri,
          headers: signed,
          timeout: this.timeoutMs,
        },
        (res) => {
          const declaredLen = Number(res.headers['content-length'] || 0);
          if (Number.isFinite(declaredLen) && declaredLen > this.maxResponseBytes) {
            res.destroy();
            done(new Error('S3 object exceeds max response bytes'));
            return;
          }
          const headers: Record<string, string> = {};
          for (const [k, v] of Object.entries(res.headers)) {
            if (v !== undefined) headers[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : v;
          }
          done(null, {
            status: res.statusCode ?? 502,
            headers,
            stream: res,
            abort: () => {
              res.destroy();
              req.destroy();
            },
          });
        }
      );
      req.on('timeout', () => req.destroy(new Error('S3 request timeout')));
      req.on('error', (err) => done(err));
      req.end();
    });
  }

  async deleteObject(key: string): Promise<boolean> {
    await this.ensureBucket();
    const res = await this.request('DELETE', key);
    return res.status === 204 || res.status === 200;
  }

  async listObjectsV2(prefix = '', maxKeys = 100): Promise<S3GetResult> {
    await this.ensureBucket();
    const q: Record<string, string> = { 'list-type': '2', 'max-keys': String(maxKeys) };
    if (prefix) q['prefix'] = prefix;
    return this.request('GET', '', q);
  }
}
