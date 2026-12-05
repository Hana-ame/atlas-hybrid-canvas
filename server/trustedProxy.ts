/**
 * 可信反向代理对端判定。
 *
 * 与 pi-runner 的 `isTrustedProxyPeer` 保持同一策略：
 *  - 环回地址（127.0.0.0/8、::1）永远可信；
 *  - 其余地址只有在显式列进 `ATLAS_TRUSTED_PROXIES`（CIDR 或单 IP）时才可信；
 *  - 不再把 10/8、192.168/16、172.16/12 当作隐式可信 —— 这些正是容器网段，
 *    一旦默认信任，任何能起一个容器（或直接连到该网段）的租户都能伪造
 *    X-Forwarded-For 绕过 IP 限流与房间绑定。
 *
 * 环境变量缺省时由调用方传入空数组，行为即“只信任环回”，与 pi-runner 默认
 * `PI_TRUSTED_PROXIES` 未设置时一致。
 */

export function normalizeIp(raw: string): string {
  const ip = String(raw || '').trim();
  if (ip.startsWith('::ffff:')) return ip.slice(7);
  // IPv6 zone id（fe80::1%eth0）不参与匹配
  const pct = ip.indexOf('%');
  return pct >= 0 ? ip.slice(0, pct) : ip;
}

export function parseTrustedProxies(raw: string | undefined | null): string[] {
  return String(raw || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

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
  if (isLoopbackIp(ip)) return true;
  if (Array.isArray(trustedProxies)) {
    for (const rule of trustedProxies) {
      if (typeof rule === 'string' && ipMatchesCidr(ip, rule)) return true;
    }
  }
  return false;
}
