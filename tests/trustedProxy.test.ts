import test from 'node:test';
import assert from 'node:assert/strict';
import {
  auditTrustedProxies,
  ipMatchesCidr,
  isLoopbackIp,
  isTrustedProxyPeer,
  normalizeIp,
  parseTrustedProxies,
  readClientIpHeader,
  resolveClientIp,
} from '../server/gate/trustedProxy.ts';

test('trustedProxy: normalizeIp 剥离 IPv4-mapped 前缀与 IPv6 zone id', () => {
  assert.equal(normalizeIp('::ffff:10.1.2.3'), '10.1.2.3');
  assert.equal(normalizeIp('fe80::1%eth0'), 'fe80::1');
  assert.equal(normalizeIp('  192.168.1.5  '), '192.168.1.5');
  // 十六进制形态的 IPv4-mapped 同样是「某个 IPv4」，不能只切 7 个字符
  assert.equal(normalizeIp('::ffff:7f00:1'), '127.0.0.1');
  assert.equal(normalizeIp('::FFFF:AC12:5'), '172.18.0.5');
  assert.equal(normalizeIp('::ffff:0:1'), '0.0.0.1');
  // 不是 IPv4-mapped 的 IPv6 原样保留
  assert.equal(normalizeIp('::2:0:0'), '::2:0:0');
});

test('trustedProxy: isLoopbackIp 只认 127/8 与 ::1', () => {
  assert.equal(isLoopbackIp('127.0.0.1'), true);
  assert.equal(isLoopbackIp('127.13.9.2'), true);
  assert.equal(isLoopbackIp('::1'), true);
  assert.equal(isLoopbackIp('::ffff:127.0.0.1'), true);
  assert.equal(isLoopbackIp('10.0.0.1'), false);
  assert.equal(isLoopbackIp('172.18.0.5'), false);
});

test('trustedProxy: ipMatchesCidr 支持单 IP、CIDR 与非法输入拒绝', () => {
  assert.equal(ipMatchesCidr('10.1.2.3', '10.0.0.0/8'), true);
  assert.equal(ipMatchesCidr('172.18.0.5', '172.16.0.0/12'), true);
  assert.equal(ipMatchesCidr('172.32.0.5', '172.16.0.0/12'), false);
  assert.equal(ipMatchesCidr('192.168.1.5', '192.168.1.5'), true);
  assert.equal(ipMatchesCidr('192.168.1.6', '192.168.1.5'), false);
  assert.equal(ipMatchesCidr('1.2.3.4', '0.0.0.0/0'), true);
  assert.equal(ipMatchesCidr('1.2.3.4', '10.0.0.0/33'), false);
  assert.equal(ipMatchesCidr('not-an-ip', '10.0.0.0/8'), false);
});

test('trustedProxy: ipMatchesCidr 支持 IPv6 CIDR（128-bit）', () => {
  // /64 是容器与主机最常见的一档。32 位掩码在这里必然算错：要么丢掉高 96 位，
  // 要么把整个前缀当成「精确匹配」，两种都会让白名单静默失效。
  assert.equal(ipMatchesCidr('2001:db8:1:2::5', '2001:db8:1:2::/64'), true);
  assert.equal(ipMatchesCidr('2001:db8:1:3::5', '2001:db8:1:2::/64'), false);
  // 压缩写法与完整写法必须等价
  assert.equal(ipMatchesCidr('2001:0db8:0000:0000:0000:0000:0000:0005', '2001:db8::/32'), true);
  assert.equal(ipMatchesCidr('2001:db8::1', '0:0:0:0:0:0:0:1'), false);
  assert.equal(ipMatchesCidr('::1', '0:0:0:0:0:0:0:1'), true);
  // 非 8 对齐的前缀：ULA /7、link-local /10 都横跨多个 /64
  assert.equal(ipMatchesCidr('fc00::1', 'fc00::/7'), true);
  assert.equal(ipMatchesCidr('fd12:3456::1', 'fc00::/7'), true);
  assert.equal(ipMatchesCidr('fe80::1', 'fe80::/10'), true);
  assert.equal(ipMatchesCidr('fec0::1', 'fc00::/7'), false);
  // /128 与 /0 两端
  assert.equal(ipMatchesCidr('2001:db8::1', '2001:db8::1/128'), true);
  assert.equal(ipMatchesCidr('2001:db8::1', '2001:db8::2/128'), false);
  assert.equal(ipMatchesCidr('2001:db8::1', '::/0'), true);
  // 地址族不相通：v4 规则不放行 v6，v6 规则不放行 v4
  assert.equal(ipMatchesCidr('2001:db8::1', '0.0.0.0/0'), false);
  assert.equal(ipMatchesCidr('1.2.3.4', '::/0'), false);
  // 前缀越界与跨族前缀按非法配置拒绝，不当成 /32
  assert.equal(ipMatchesCidr('2001:db8::1', '2001:db8::/129'), false);
  assert.equal(ipMatchesCidr('1.2.3.4', '1.2.3.0/64'), false);
  assert.equal(ipMatchesCidr('2001:db8::1', '1.2.3.0/24'), false);
});

test('trustedProxy: IPv4-mapped 的任意写法都折叠到同一条 IPv4 规则', () => {
  assert.equal(ipMatchesCidr('::ffff:127.0.0.1', '127.0.0.1/32'), true);
  assert.equal(ipMatchesCidr('::ffff:7f00:1', '127.0.0.1'), true);
  assert.equal(ipMatchesCidr('::FFFF:7f00:1', '127.0.0.1/32'), true);
  assert.equal(ipMatchesCidr('::ffff:ac12:5', '172.16.0.0/12'), true);
  // 不是 mapped 的 IPv6 不得被折叠成 IPv4
  assert.equal(ipMatchesCidr('::2:0:0', '0.0.0.2'), false);
  assert.equal(ipMatchesCidr('64:ff9b::1.2.3.4', '1.2.3.4'), false);
});

test('trustedProxy: auditTrustedProxies 挑出非法条目与「信任所有对端」的条目', () => {
  const audit = auditTrustedProxies([
    '172.16.0.0/12',
    ' 2001:db8::/32 ',
    '127.0.0.1',
    'localhost', // 域名不是 IP 字面量
    '1.2.3.4/64', // IPv4 写了 IPv6 的前缀长度
    'fd00::/129', // 前缀越界
    '1.2.3.256/24', // 非法八位组
    '::ffff:1.2.3.4/128', // 折叠成 v4 后 /128 越界
    '10.0.0.0/8x', // 前缀不是数字
    '0.0.0.0/0',
    '::/0',
    '   ',
  ]);
  assert.deepEqual(audit.valid, ['172.16.0.0/12', '2001:db8::/32', '127.0.0.1', '0.0.0.0/0', '::/0']);
  assert.deepEqual(audit.open, ['0.0.0.0/0', '::/0']);
  assert.deepEqual(
    audit.invalid.map((i) => i.rule),
    ['localhost', '1.2.3.4/64', 'fd00::/129', '1.2.3.256/24', '::ffff:1.2.3.4/128', '10.0.0.0/8x']
  );
  // 原因要能直接照着改：说清是族不对、越界，还是写法有问题
  assert.match(audit.invalid[0].reason, /不是 IP 字面量/);
  assert.match(audit.invalid[1].reason, /IPv4.*\/32/s);
  assert.match(audit.invalid[2].reason, /\/128/);
  assert.match(audit.invalid[3].reason, /不是 IP 字面量/);
  assert.match(audit.invalid[4].reason, /mapped|点分/);
  assert.match(audit.invalid[5].reason, /前缀/);
});

test('trustedProxy: 校验与匹配同源 —— audit 判合法的规则不会「永不命中」', () => {
  // 这三条是历史上真实踩过的写法：mapped 带 /128、IPv4 写 IPv6 前缀、域名
  assert.deepEqual(auditTrustedProxies(['::ffff:1.2.3.4']).invalid, []);
  assert.equal(ipMatchesCidr('1.2.3.4', '::ffff:1.2.3.4'), true);
  assert.deepEqual(auditTrustedProxies(['10.0.0.0/8']).invalid, []);
  assert.equal(ipMatchesCidr('10.1.2.3', '10.0.0.0/8'), true);
  // 非法规则在匹配侧同样显式拒绝，而不是碰巧返回 false
  assert.equal(ipMatchesCidr('2001:db8::1', 'fd00::/129'), false);
  assert.equal(ipMatchesCidr('1.2.3.4', '1.2.3.0/64'), false);
  assert.equal(ipMatchesCidr('1.2.3.4', 'localhost'), false);
});

test('trustedProxy: 未配置白名单时谁都不信，环回也不额外放水', () => {
  const none = parseTrustedProxies(undefined);
  assert.deepEqual(none, []);
  // 本机任意进程都能连 8787 并伪造 CF-Connecting-IP，与远端攻击者能力相同
  assert.equal(isTrustedProxyPeer('127.0.0.1', none), false);
  assert.equal(isTrustedProxyPeer('::1', none), false);
  // 这三个正是容器网段：默认信任它们等于让同网段任意进程伪造转发头
  assert.equal(isTrustedProxyPeer('10.0.0.7', none), false);
  assert.equal(isTrustedProxyPeer('192.168.1.7', none), false);
  assert.equal(isTrustedProxyPeer('172.18.0.7', none), false);
});

test('trustedProxy: 显式 CIDR 白名单只放行命中项，环回需要显式授权', () => {
  const list = parseTrustedProxies(' 172.16.0.0/12 , 203.0.113.9 ,, ');
  assert.deepEqual(list, ['172.16.0.0/12', '203.0.113.9']);
  assert.equal(isTrustedProxyPeer('172.18.0.7', list), true);
  assert.equal(isTrustedProxyPeer('203.0.113.9', list), true);
  assert.equal(isTrustedProxyPeer('203.0.113.10', list), false);
  assert.equal(isTrustedProxyPeer('198.51.100.1', list), false);
  // 环回不在白名单里就不算可信；host 模式部署必须自己写进去
  assert.equal(isTrustedProxyPeer('127.0.0.1', list), false);
  const withLoopback = parseTrustedProxies('127.0.0.1/32,::1');
  assert.equal(isTrustedProxyPeer('127.0.0.1', withLoopback), true);
  assert.equal(isTrustedProxyPeer('::1', withLoopback), true);
  assert.equal(isTrustedProxyPeer('127.5.0.1', withLoopback), false);
  // IPv6 白名单同样按 128 位前缀生效（旧实现里 prefix > 32 直接 false，等于永不命中）
  const withV6 = parseTrustedProxies('fd00::/8,2001:db8:1:2::/64');
  assert.equal(isTrustedProxyPeer('fd00::5', withV6), true);
  assert.equal(isTrustedProxyPeer('2001:db8:1:2::9', withV6), true);
  assert.equal(isTrustedProxyPeer('2001:db8:1:3::9', withV6), false);
  assert.equal(isTrustedProxyPeer('172.18.0.7', withV6), false);
});

test('trustedProxy: readClientIpHeader 只接受单个 IP 字面量', () => {
  assert.equal(readClientIpHeader({ 'cf-connecting-ip': '203.0.113.7' }), '203.0.113.7');
  assert.equal(readClientIpHeader({ 'cf-connecting-ip': '  ::ffff:203.0.113.7 ' }), '203.0.113.7');
  assert.equal(readClientIpHeader({ 'cf-connecting-ip': '[2001:db8::1]' }), '2001:db8::1');
  // 逗号多值 / 域名 / 带端口 / 重复头，一律不接受
  assert.equal(readClientIpHeader({ 'cf-connecting-ip': '203.0.113.7, 10.0.0.1' }), null);
  assert.equal(readClientIpHeader({ 'cf-connecting-ip': 'evil.example.com' }), null);
  assert.equal(readClientIpHeader({ 'cf-connecting-ip': '203.0.113.7:443' }), null);
  assert.equal(readClientIpHeader({ 'cf-connecting-ip': ['203.0.113.7', '10.0.0.1'] }), null);
  assert.equal(readClientIpHeader({ 'cf-connecting-ip': '' }), null);
  assert.equal(readClientIpHeader({}), null);
  assert.equal(readClientIpHeader(undefined), null);
});

test('trustedProxy: resolveClientIp 只在对端可信时读头，CF 头优先于 XFF', () => {
  // 对端不可信：连读都不读，直接 socket IP
  assert.equal(
    resolveClientIp({ socketIp: '198.51.100.7', trusted: false, headers: { 'cf-connecting-ip': '203.0.113.9' } }),
    '198.51.100.7'
  );
  assert.equal(resolveClientIp({ socketIp: '::ffff:127.0.0.1', trusted: false }), '127.0.0.1');
  // 对端可信：单值 CF 头赢过 XFF 链
  assert.equal(
    resolveClientIp({
      socketIp: '172.18.0.5',
      trusted: true,
      headers: { 'cf-connecting-ip': '203.0.113.9', 'x-forwarded-for': '1.1.1.1, 198.51.100.2' },
    }),
    '203.0.113.9'
  );
  // CF 头非法 → 退回 XFF 最右一跳
  assert.equal(
    resolveClientIp({
      socketIp: '172.18.0.5',
      trusted: true,
      headers: { 'cf-connecting-ip': 'garbage', 'x-forwarded-for': '1.1.1.1, 198.51.100.2' },
    }),
    '198.51.100.2'
  );
  // XFF 最右一跳同样必须是合法字面量：否则 abc / 带端口各自成为一个限流桶，
  // 轮换垃圾值就能绕过限流
  assert.equal(
    resolveClientIp({ socketIp: '172.18.0.5', trusted: true, headers: { 'x-forwarded-for': 'garbage' } }),
    '172.18.0.5'
  );
  assert.equal(
    resolveClientIp({
      socketIp: '172.18.0.5',
      trusted: true,
      headers: { 'x-forwarded-for': '1.1.1.1, 203.0.113.7:443' },
    }),
    '172.18.0.5'
  );
  // 最右一跳是合法 IPv6 时仍然采信
  assert.equal(
    resolveClientIp({
      socketIp: '172.18.0.5',
      trusted: true,
      headers: { 'x-forwarded-for': '1.1.1.1, 2001:db8::1' },
    }),
    '2001:db8::1'
  );
  // 什么头都没有 → socket IP
  assert.equal(resolveClientIp({ socketIp: '172.18.0.5', trusted: true, headers: {} }), '172.18.0.5');
});
