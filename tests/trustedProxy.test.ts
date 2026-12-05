import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ipMatchesCidr,
  isLoopbackIp,
  isTrustedProxyPeer,
  normalizeIp,
  parseTrustedProxies,
} from '../server/trustedProxy.ts';

test('trustedProxy: normalizeIp 剥离 IPv4-mapped 前缀与 IPv6 zone id', () => {
  assert.equal(normalizeIp('::ffff:10.1.2.3'), '10.1.2.3');
  assert.equal(normalizeIp('fe80::1%eth0'), 'fe80::1');
  assert.equal(normalizeIp('  192.168.1.5  '), '192.168.1.5');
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

test('trustedProxy: 未配置白名单时只有环回可信，容器网段不再隐式可信', () => {
  const none = parseTrustedProxies(undefined);
  assert.deepEqual(none, []);
  assert.equal(isTrustedProxyPeer('127.0.0.1', none), true);
  assert.equal(isTrustedProxyPeer('::1', none), true);
  // 这三个正是容器网段：默认信任它们等于让同网段任意进程伪造 XFF
  assert.equal(isTrustedProxyPeer('10.0.0.7', none), false);
  assert.equal(isTrustedProxyPeer('192.168.1.7', none), false);
  assert.equal(isTrustedProxyPeer('172.18.0.7', none), false);
});

test('trustedProxy: 显式 CIDR 白名单只放行命中项', () => {
  const list = parseTrustedProxies(' 172.16.0.0/12 , 203.0.113.9 ,, ');
  assert.deepEqual(list, ['172.16.0.0/12', '203.0.113.9']);
  assert.equal(isTrustedProxyPeer('172.18.0.7', list), true);
  assert.equal(isTrustedProxyPeer('203.0.113.9', list), true);
  assert.equal(isTrustedProxyPeer('203.0.113.10', list), false);
  assert.equal(isTrustedProxyPeer('198.51.100.1', list), false);
  // 环回白名单关闭也仍然可信，避免本机探活被当成公网来源
  assert.equal(isTrustedProxyPeer('127.0.0.1', list), true);
});
