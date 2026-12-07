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

/** `::ffff:7f00:1` 这种十六进制写法的 IPv4-mapped 地址（Node 在某些路径上会给）。 */
const HEX_MAPPED_IPV6_RE = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i;

export function normalizeIp(raw: string): string {
  const ip = String(raw || '').trim();
  // IPv6 zone id（fe80::1%eth0）不参与匹配
  const pct = ip.indexOf('%');
  const bare = pct >= 0 ? ip.slice(0, pct) : ip;
  // `::ffff:` 后面是十六进制而不是点分时，直接切 7 个字符只会得到 `7f00:1` 这种
  // 半截值 —— 既不是合法 IPv4 也不是合法 IPv6，白名单与限流桶会一起静默失效。
  const mapped = HEX_MAPPED_IPV6_RE.exec(bare);
  if (mapped) {
    const hi = parseInt(mapped[1], 16);
    const lo = parseInt(mapped[2], 16);
    return `${hi >>> 8}.${hi & 0xff}.${lo >>> 8}.${lo & 0xff}`;
  }
  const lower = bare.toLowerCase();
  if (lower.startsWith('::ffff:')) {
    const rest = lower.slice(7);
    if (net.isIP(rest) === 4) return rest;
  }
  if (net.isIP(lower) === 6) return lower;
  return bare;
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
    if (!/^(0|[1-9]\d{0,2})$/.test(part)) return null;
    const n = Number(part);
    if (n > 255) return null;
    acc = (acc << 8) + n;
  }
  return acc >>> 0;
}

/**
 * IPv6 字面量 → 128-bit 大整数。
 *
 * 严格解析：只接受 `net.isIP()` 认可的形态，`::` 压缩与末尾内嵌 IPv4 都支持，
 * 其余（zone 之外的空组、超长组、`:::`）一律 null。IPv6 不能像 IPv4 那样用位运算，
 * 32 位 Number 掩码在 /64 上会直接丢高位，所以整条路径都走 BigInt。
 */
function ipv6ToBigInt(raw: string): bigint | null {
  let s = String(raw || '').trim();
  if (!s) return null;
  const pct = s.indexOf('%');
  if (pct >= 0) s = s.slice(0, pct);
  if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1);
  if (net.isIP(s) !== 6) return null;
  // 末尾内嵌 IPv4（::ffff:1.2.3.4 / 64:ff9b::1.2.3.4）先折成两个 16 位组，
  // 后面统一按十六进制组展开，避免两套分支。
  const lastColon = s.lastIndexOf(':');
  if (lastColon !== -1 && s.slice(lastColon + 1).includes('.')) {
    const v4 = ipv4ToUint32(s.slice(lastColon + 1));
    if (v4 === null) return null;
    const hi = ((v4 >>> 16) & 0xffff).toString(16);
    const lo = (v4 & 0xffff).toString(16);
    s = `${s.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - left.length - right.length;
  // 没有 `::` 时必须正好 8 组；有 `::` 时它至少替一组零
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = halves.length === 2 ? [...left, ...Array<string>(missing).fill('0'), ...right] : left;
  let acc = 0n;
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/i.test(g)) return null;
    acc = (acc << 16n) | BigInt(parseInt(g, 16));
  }
  return acc;
}

type ParsedIp = { family: 4; v4: number } | { family: 6; v6: bigint };

function parseIpAddress(raw: string): ParsedIp | null {
  const n = normalizeIp(raw);
  if (!n) return null;
  const v4 = ipv4ToUint32(n);
  if (v4 !== null) return { family: 4, v4 };
  const v6 = ipv6ToBigInt(n);
  if (v6 === null) return null;
  // 任何写法的 IPv4-mapped（::ffff:127.0.0.1 / ::ffff:7f00:1 / ::FFFF:...）都折叠成
  // IPv4：同一台机器只因书写形态不同就落到不同白名单规则上，是最容易被忽略的绕过口。
  if (v6 >> 32n === 0xffffn) return { family: 4, v4: Number(v6 & 0xffffffffn) };
  return { family: 6, v6 };
}

type TrustedRule =
  | { family: 4; net: number; bits: 32; prefix: number }
  | { family: 6; net: bigint; bits: 128; prefix: number };

type RuleParse = { ok: true; rule: TrustedRule } | { ok: false; reason: string };

/**
 * 解析一条白名单规则（单 IP 或 CIDR）。
 *
 * **校验与匹配共用这一个解析器**：如果校验另写一套，就会出现「启动时说过得去、
 * 运行时永远不命中」的规则 —— 这正是 `1.2.3.4/64`、`fd00::/129` 这类笔误的实际后果，
 * 而且它在运行期完全静默。
 */
function parseTrustedRule(raw: string): RuleParse {
  const text = String(raw || '').trim();
  if (!text) return { ok: false, reason: '空条目' };
  const slash = text.indexOf('/');
  const netText = slash === -1 ? text : text.slice(0, slash);
  const net = parseIpAddress(netText);
  if (!net) {
    return { ok: false, reason: `「${netText}」不是 IP 字面量（要 1.2.3.4 或 2001:db8::1 这种裸地址，不要写域名）` };
  }
  const bits = net.family === 4 ? 32 : 128;
  const mappedHint =
    net.family === 4 && netText.toLowerCase().includes('::ffff:')
      ? '；IPv4-mapped 请写成点分形式，例如 127.0.0.1/32'
      : '';
  if (slash === -1) {
    return net.family === 4
      ? { ok: true, rule: { family: 4, net: net.v4, bits: 32, prefix: 32 } }
      : { ok: true, rule: { family: 6, net: net.v6, bits: 128, prefix: 128 } };
  }
  const prefixText = text.slice(slash + 1);
  if (!/^\d{1,3}$/.test(prefixText)) {
    return { ok: false, reason: `前缀「${prefixText}」不是 0–${bits} 的十进制整数${mappedHint}` };
  }
  const prefix = Number(prefixText);
  if (prefix > bits) {
    return {
      ok: false,
      reason: `${netText} 是 IPv${net.family}，前缀最长 /${bits}，写 /${prefix} 会让这条规则永不命中${mappedHint}`,
    };
  }
  return net.family === 4
    ? { ok: true, rule: { family: 4, net: net.v4, bits: 32, prefix } }
    : { ok: true, rule: { family: 6, net: net.v6, bits: 128, prefix } };
}

export type TrustedProxyAudit = {
  /** 语法合法、真正参与匹配的条目。 */
  valid: string[];
  /** 语法非法、只会在匹配时被丢弃的条目（运行期静默，所以必须在启动时说）。 */
  invalid: { rule: string; reason: string }[];
  /** 前缀为 0 的条目：`0.0.0.0/0` / `::/0` 等于信任所有对端。 */
  open: string[];
};

/**
 * 启动期白名单审计。
 *
 * 三种「写了但不生效 / 生效过头」的情况都必须在启动时说出来：
 *  1. 语法非法（`localhost`、`1.2.3.4/64`、`fd00::/129`）—— 运行期只会静默跳过；
 *  2. 全部非法 —— 等价于白名单为空，即不信任任何代理，转发头整条被丢弃；
 *  3. 前缀 0 —— 等于把限流与锁定的 key 交给任意客户端自选。
 */
export function auditTrustedProxies(rules: string[]): TrustedProxyAudit {
  const valid: string[] = [];
  const invalid: { rule: string; reason: string }[] = [];
  const open: string[] = [];
  for (const item of Array.isArray(rules) ? rules : []) {
    const text = String(item ?? '').trim();
    if (!text) continue;
    const parsed = parseTrustedRule(text);
    if (!parsed.ok) {
      invalid.push({ rule: text, reason: parsed.reason });
      continue;
    }
    valid.push(text);
    if (parsed.rule.prefix === 0) open.push(text);
  }
  return { valid, invalid, open };
}

/**
 * CIDR / 单 IP 匹配，IPv4 与 IPv6 各自按自身位宽比较（32 / 128）。
 *
 * 地址族必须一致：`0.0.0.0/0` 不匹配任何 IPv6 地址，`::/0` 也不匹配 IPv4。
 * 前缀长度按族校验，`1.2.3.4/64` 这种跨族前缀视为非法配置而不是当成 /32。
 */
export function ipMatchesCidr(ip: string, rule: string): boolean {
  const target = parseIpAddress(ip);
  if (!target) return false;
  const parsed = parseTrustedRule(rule);
  if (!parsed.ok) return false;
  const r = parsed.rule;
  if (r.family !== target.family) return false;
  if (r.prefix === 0) return true;
  if (r.family === 4 && target.family === 4) {
    const mask = (0xffffffff << (32 - r.prefix)) >>> 0;
    return (target.v4 & mask) === (r.net & mask);
  }
  if (r.family === 6 && target.family === 6) {
    const shift = BigInt(128 - r.prefix);
    return target.v6 >> shift === r.net >> shift;
  }
  return false;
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
