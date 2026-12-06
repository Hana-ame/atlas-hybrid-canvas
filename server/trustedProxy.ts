/**
 * 可信反向代理对端判定。
 *
 * 与 pi-runner / git-gateway 的 `isTrustedProxyPeer` 保持同一策略：
 *  - 只有显式列进 `ATLAS_TRUSTED_PROXIES`（CIDR 或单 IP）的对端才可信，没有例外；
 *  - 环回不再隐式可信：本机起的任意进程同样能连 8787 并伪造 `CF-Connecting-IP`，
 *    对本地地址额外放水没有任何安全收益。host 模式（nginx 直连 127.0.0.1）部署时
 *    必须把 `127.0.0.1/32` 显式写进白名单；
 *  - 不再把 10/8、192.168/16、172.16/12 当作隐式可信 —— 这些正是容器网段，
 *    一旦默认信任，任何能起一个容器（或直接连到该网段）的租户都能伪造
 *    `CF-Connecting-IP` 绕过 IP 限流与房间绑定。
 *
 * 环境变量缺省时由调用方传入空数组，行为即“不信任任何代理”，与 pi-runner 默认
 * `PI_TRUSTED_PROXIES` 未设置时一致。
 */

import net from 'node:net';

/** 客户端真实 IP 的唯一来源：nginx 用 `$remote_addr` 覆写的单值头。 */
export const CLIENT_IP_HEADER = 'cf-connecting-ip';

export function normalizeIp(raw: string): string {
  const ip = String(raw || '').trim();
  if (ip.startsWith('::ffff:')) return ip.slice(7);
  // IPv6 zone id（fe80::1%eth0）不参与匹配
  const pct = ip.indexOf('%');
  return pct >= 0 ? ip.slice(0, pct) : ip;
}

/**
 * 严格解析一个 IP 字面量。
 *
 * 头里的值来自网络：可能是域名、逗号拼接的多值、带端口、甚至任意字符串。
 * 只接受 `net.isIP` 认可的裸地址，其余一律返回 null（调用方退回 socket IP），
 * 避免把垃圾值当成限流 key 或写进审计日志。
 */
export function parseIpLiteral(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (!raw || raw.length > 64) return null;
  const bare = raw.startsWith('[') && raw.endsWith(']') ? raw.slice(1, -1) : raw;
  if (net.isIP(bare) === 0) return null;
  return normalizeIp(bare);
}

/**
 * 读 `CF-Connecting-IP`。
 *
 * 重复头（数组）时该头不可采信，返回 null —— 调用方会继续尝试 XFF 回退，
 * 而不是把整条请求判为不可信。两者语义不同，这里的返回值只表示"这个头的值不可用"。
 */
export function readClientIpHeader(headers: Record<string, unknown> | undefined): string | null {
  if (!headers) return null;
  return parseIpLiteral(headers[CLIENT_IP_HEADER]);
}

/**
 * 客户端真实 IP 的解析全流程（限流、锁定、房间绑定的 key）。
 *
 * 1. 对端不可信 → 一律 socket IP，转发头连读都不读；
 * 2. 对端可信 → 优先 `CF-Connecting-IP`（nginx 用 `$remote_addr` 覆写的单值头）；
 * 3. 兼容尚未升级的 nginx：退回 X-Forwarded-For 的最右一跳，且**同样要求是合法
 *    IP 字面量** —— 否则 `abc`、`1.2.3.4:5678` 这类垃圾值会各自成为一个限流桶，
 *    轮换垃圾值即可绕过限流。
 *
 * 单值头优先的原因是它没有"第几跳"的歧义，也不需要 split/join —— XFF 的
 * 右起索引在多层代理下极易算错，而这里一旦算错就是限流绕过。
 */
export function resolveClientIp(options: {
  socketIp: string;
  trusted: boolean;
  headers?: Record<string, unknown>;
}): string {
  const peer = normalizeIp(options.socketIp) || 'unknown';
  if (!options.trusted) return peer;
  const fromHeader = readClientIpHeader(options.headers);
  if (fromHeader) return fromHeader;
  const rawXff = options.headers?.['x-forwarded-for'];
  const xff = Array.isArray(rawXff) ? rawXff.join(',') : String(rawXff || '');
  const hops = xff
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  if (hops.length > 0) {
    // 与 CF 头走同一个严格解析器：垃圾值不得成为限流 key
    return parseIpLiteral(hops[hops.length - 1]) ?? peer;
  }
  return peer;
}

export function parseTrustedProxies(raw: string | undefined | null): string[] {
  return String(raw || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * 仅用于诊断与日志着色。**不参与信任判定** —— 环回地址与公网地址一视同仁，
 * 必须命中 `ATLAS_TRUSTED_PROXIES` 才允许读取转发头。
 */
export function isLoopbackIp(ip: string): boolean {
  const n = normalizeIp(ip);
  if (n === '::1') return true;
  if (n.startsWith('127.')) return true;
  return false;
}

function ipv4ToUint32(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let acc = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n > 255) return null;
    acc = (acc << 8) + n;
  }
  return acc >>> 0;
}

/** 只支持 IPv4 的 CIDR / 单 IP；IPv6 仅接受精确匹配。 */
export function ipMatchesCidr(ip: string, rule: string): boolean {
  const target = normalizeIp(ip);
  const raw = String(rule || '').trim();
  if (!target || !raw) return false;
  const slash = raw.indexOf('/');
  if (slash === -1) return normalizeIp(raw) === target;
  const netStr = normalizeIp(raw.slice(0, slash));
  const prefix = Number(raw.slice(slash + 1));
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) return false;
  const ipNum = ipv4ToUint32(target);
  const netNum = ipv4ToUint32(netStr);
  if (ipNum === null || netNum === null) return false;
  if (prefix === 0) return true;
  const mask = (0xffffffff << (32 - prefix)) >>> 0;
  return (ipNum & mask) === (netNum & mask);
}

export function isTrustedProxyPeer(socketIp: string, trustedProxies: string[] = []): boolean {
  const ip = normalizeIp(socketIp);
  if (!ip) return false;
  // 环回不再隐式可信：本机进程与远端攻击者的能力相同，都必须靠白名单显式授权。
  if (Array.isArray(trustedProxies)) {
    for (const rule of trustedProxies) {
      if (typeof rule === 'string' && ipMatchesCidr(ip, rule)) return true;
    }
  }
  return false;
}
