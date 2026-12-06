# v124 — IPv6 CIDR 按 128 位匹配，mapped 地址归一

> 发布日期：2026-12-07

## 修复（Fixed）

- **`server/trustedProxy.ts` · `ipMatchesCidr`**：补 IPv6 分支，按 128 位前缀比较。

  v123 的「已知遗留」把这条挂着：前缀大于 32 直接 `return false`，于是
  `ATLAS_TRUSTED_PROXIES=2001:db8::/32` 这类 IPv6 白名单**永不命中**；而不带斜杠的
  精确比对是字符串比较，`2001:0db8:0000:0000:0000:0000:0000:0001` 与 `2001:db8::1`
  被当成两个地址。按 IPv6 部署时的后果是：代理对端不再被信任 → `CF-Connecting-IP`
  连读都不读 → 所有客户端塌缩到 socket IP 一个限流桶，口令渐进锁定变成「一人连错锁死所有人」。

  实现要点：

  - `ipv6ToBigInt()`：严格解析（先过 `net.isIP() === 6`），支持 `::` 压缩与末尾内嵌 IPv4
    （`::ffff:1.2.3.4`、`64:ff9b::1.2.3.4`），整数走 BigInt —— 32 位 Number 掩码在 /64 上
    会直接丢掉高 96 位，这是本 bug 的根因。
  - 前缀上限按地址族取 32 / 128；`1.2.3.4/64` 这类跨族前缀视为非法配置，不当成 /32 将就。
  - 地址族必须一致：`0.0.0.0/0` 不放行任何 IPv6 地址，`::/0` 也不放行任何 IPv4 地址。

- **`server/trustedProxy.ts` · `normalizeIp`**：`::ffff:` 后面是十六进制时不再盲切 7 个字符。

  `::ffff:7f00:1` 被切成 `7f00:1` —— 既不是合法 IPv4 也不是合法 IPv6，作为限流 key 时
  永远匹配不到白名单，也不会与 `127.0.0.1` 合桶。现在按 `::ffff:HHHH:HHHH` 折叠回点分；
  点分形态仍走原路径（剥前缀后必须 `net.isIP() === 4` 才算有效剥离）。

## 新增（Added）

- **`tests/trustedProxy.test.ts`**：新增两个用例 —— IPv6 CIDR（/64 边界、非 8 对齐的 /7 与 /10、
  /128、`::/0`、族隔离、前缀越界、跨族前缀共 17 条断言）与 mapped 折叠（点分/十六进制/
  大写、非 mapped 不得误折叠共 6 条）。既有的 `normalizeIp` 与「显式白名单」两个用例也补了
  十六进制 mapped 与 IPv6 白名单断言。

## 三仓一致性

同一缺陷在 pi-runner v1.5.5、git-gateway v3.4.5 同批修复。三份实现逐行同构
（`ipv6ToBigInt` → `parseIpAddress` → 按族取位宽），差异只有 `normalizeIp` 的空值语义
沿用各自约定（canvas / git-gateway 返回原串或 `'unknown'`，pi-runner 返回 `'unknown'`）。

## 验证

本地：`tsc --noEmit` 干净；`tests/trustedProxy.test.ts` 9/9；全量 270/270。

变异（手工反向验证）：把 `bits` 退回常量 `32` → IPv6 CIDR 与「显式白名单」两个用例变红；
把 mapped 正则置空 → `normalizeIp` 用例变红。

CI 为最终判据。
