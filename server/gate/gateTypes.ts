/**
 * @file server/gate/gateTypes.ts
 * @description 鉴权网关共享类型契约（零运行时依赖叶节点，避免 gate 子模块间类型环）。
 */

import type express from 'express';
import type { ResolvedRoomIdentity, RoomAction, RoomPermissionRegistry } from './roomPermissions';

export interface AtlasGateConfig {
  noAuth: boolean;
  trustProxy: boolean;
  trustedProxies: string[];
  corsAllowedOrigins: Set<string>;
  authSessionSecret: string;
  blueprintSaveKey: string;
  agentApiKey: string;
  proxyAccessKey: string;
  proxyApiKey: string;
  storageFetchKey: string;
  storageAdminKey: string;
  proxyRateLimitPerMin: number;
  publicReadOnly: boolean;
  roomMembersJson: string;
}

export type WsUpgradeDecision =
  | { ok: true; clientIp: string; readOnly?: boolean; actor?: string }
  | { ok: false; status: 401 | 403 };

export interface AtlasGate {
  readonly enabled: boolean;
  readonly noAuth: boolean;
  readonly isTrustedProxyRequest: (req: express.Request) => boolean;
  readonly getRealClientIp: (req: express.Request) => string;
  readonly checkRateLimit: (ip: string) => { ok: boolean; retryAfterSec?: number };
  readonly verifyTimingSafeKey: (expected: string, provided: string) => boolean;
  readonly extractRequestProxyToken: (req: express.Request) => string;
  readonly verifyProxyClientToken: (provided: string) => boolean;
  readonly verifySaveKey: (providedKey: string) => boolean;
  readonly verifySaveCookie: (req: express.Request) => boolean;
  readonly verifyAdminAuth: (req: express.Request) => boolean;
  readonly verifyDownloadKey: (req: express.Request) => { ok: boolean; status: number; error?: string };
  readonly requireClientAuth: express.RequestHandler;
  readonly requireProxyAdminAuth: express.RequestHandler;
  readonly requireAgentAuth: express.RequestHandler;
  readonly requireRollbackAuth: express.RequestHandler;
  readonly requireMailboxClearAuth: express.RequestHandler;
  readonly requireSessionOrAgentKey: express.RequestHandler;
  readonly requireStorageUploadAuth: express.RequestHandler;
  readonly requireStorageFetchAuth: express.RequestHandler;
  readonly requireStorageReadAuth: express.RequestHandler;
  readonly authorizeWsUpgrade: (req: import('node:http').IncomingMessage) => WsUpgradeDecision;
  readonly resolveApiCoreSaveKey: () => string;
  readonly applyNoAuthHeaders: (headers: Record<string, string>) => void;
  readonly applyAuthCookieHeaders: (req: express.Request, headers: Record<string, string>) => void;
  readonly roomPermissions: RoomPermissionRegistry;
  readonly publicReadOnly: boolean;
  readonly resolveRequestIdentity: (req: express.Request) => ResolvedRoomIdentity;
  readonly canAccessRoom: (req: express.Request, roomPath: string, action: RoomAction) => boolean;
  readonly requireRoomReadAuth: (resolveRoom: (req: express.Request) => string | null) => express.RequestHandler;
  readonly requireRoomWriteAuth: (resolveRoom: (req: express.Request) => string | null) => express.RequestHandler;
  readonly applyRoomAuthHeaders: (
    req: express.Request,
    roomPath: string,
    headers: Record<string, string>
  ) => { ok: boolean; status?: number; error?: string; actor?: string };
}
