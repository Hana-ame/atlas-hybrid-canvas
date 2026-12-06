# v125 — 白名单写错要在启动时说，而不是运行期静默

> 发布日期：2026-12-07

## 修复（Fixed）

- **`server/trustedProxy.ts` · 新增 `parseTrustedRule` / `auditTrustedProxies`**：
  白名单条目在启动期逐条校验，非法条目点名告警。

  v124 之前，一条写错的规则在运行期唯一的后果是 `ipMatchesCidr` 返回 `false` ——
  没有异常、没有日志，只是那个对端「忽然不被信任」，`CF-Connecting-IP` 整条被丢弃。
  真实会写错的几种：

  | 写法 | 期望 | 实际 |
  |---|---|---|
  | `localhost` | 放行本机 | 不是 IP 字面量，永不命中 |
  | `10.0.0.0/64` | 「按 IPv6 习惯写 /64」 | IPv4 最长 /32，永不命中 |
  | `::ffff:1.2.3.4/128` | 写 mapped 更保险 | 折叠成 IPv4 后 /128 越界，永不命中 |
  | `fd00::/129` | 前缀越界 | 永不命中 |
  | `0.0.0.0/0` | 「放行内网」 | 放行**所有**对端，限流 key 可被任意客户端自选 |

  实现上把「校验」和「匹配」收到同一个解析器里：`ipMatchesCidr` 现在也走
  `parseTrustedRule`，所以不会出现「启动时说合法、运行时永不命中」的两套语义。
  每条非法条目的 reason 都带修法（是族不对、越界，还是该写成点分）。

- **`server/server.ts`**：启动时对 `ATLAS_TRUSTED_PROXIES` 做审计，三类告警：
  1. 非法条目逐条点名 + 原因；
  2. 前缀为 0 的条目单独警告「匹配所有对端，任何客户端都能伪造 CF-Connecting-IP」；
  3. `ATLAS_TRUST_PROXY=true` 且**全部条目非法**时，升级为「没有对端被授权，所有客户端
     塌缩为代理 IP 这一个限流 key」—— 并指出是「N 条条目语法非法」而不是「为空」，
     原来的文案只覆盖了后者。

  同时删掉 v123 文案里「IPv6 只能写精确地址，不支持前缀长度」—— v124 起已支持。

## 新增（Added）

- **`tests/trustedProxy.test.ts`**：+2 用例 —— `auditTrustedProxies` 对 12 条样本的
  分类（valid / invalid / open）与原因匹配；「校验与匹配同源」的正向断言（audit 判合法的
  `::ffff:1.2.3.4` 规则确实能命中 `1.2.3.4`）。

## 取舍

非法条目只告警、不拒启。理由是白名单 typo 属于配置噪声，直接 fail-closed 会让一次
手误变成服务起不来；而它造成的后果（转发头被丢弃）是降级不是失效。真正危险的是
`0.0.0.0/0` 这类「生效过头」，同样只告警 —— 但文案写清了具体后果，让日志里能一眼看到。

## 三仓一致性

同一能力在 pi-runner v1.5.6、git-gateway v3.4.6 同批补上，三份 `parseTrustedRule` /
`auditTrustedProxies` 逐行同构。

## 验证

本地：`tsc --noEmit` 干净；`tests/trustedProxy.test.ts` 11/11；全量 272/272。CI 为最终判据。
