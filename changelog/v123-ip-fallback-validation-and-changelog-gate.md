# v123 — 回退分支的校验补齐，changelog 变成 CI 门禁

> 发布日期：2026-12-07

## 改进（Changed）

- **`server/trustedProxy.ts` · `resolveClientIp`**：X-Forwarded-For 兼容回退分支不再直接
  `normalizeIp`，改走与 CF 头同一个严格解析器 `parseIpLiteral`，解析失败则落回 socket IP。

  之前的行为（实测）：`x-forwarded-for: abc` → 限流 key 变成 `"abc"`；
  `1.2.3.4:5678` → key 变成 `"1.2.3.4:5678"`。也就是说**轮换垃圾值就能换桶**，
  与 `parseIpLiteral` 注释里「垃圾值不得成为限流 key」的说法自相矛盾。
  现网因 CF 头优先命中而不可达，但兼容分支留着一个可绕过的洞没有理由。

- **`server/server.ts`**：信任配置漏配时从「静默降级」改为「说出来」，两处告警：
  - 启动时 `ATLAS_TRUST_PROXY=true` 且 `ATLAS_TRUSTED_PROXIES` 为空 → 一次 `console.warn`，
    直接说明后果（全体客户端塌缩成一个限流 key、口令锁定会一人连错锁死所有人）与配法。
  - 运行期首次出现「对端不在白名单内」→ 一次 `console.warn`，带上实际对端地址。
    只告警一次是因为漏配时每个请求都会命中，逐次打印会把日志刷爆。

- **`server/trustedProxy.ts` · `readClientIpHeader`**：注释由「重复头视为不可信」改为准确表述 ——
  数组时该头不可采信、返回 `null`，调用方**继续尝试 XFF 回退**。「这个头的值不可用」与
  「整条请求不可信」是两件事，原注释会误导后来者（实测数组时最终返回的是 XFF 的 203.0.113.7）。

## 新增（Added）

- **`scripts/check-changelog.mjs`** + `npm run changelog:check`：版本号必须同时存在版本文件与
  审查文件，否则退出码 1。版本映射为 `0.NNN.0 → vNNN`；`major !== 0` 时直接报错要求改脚本，
  避免映射错位导致守卫静默失效。同时拦截根目录 `CHANGELOG.md` / `changelog/README.md`
  这类「changelog/ 之外写日志或建索引」的违规。
- **CI**：`verify` job 在 setup-node 之后、安装依赖之前加了一步 `Changelog & review presence`。
  放这么早是因为缺文件属于排版级错误，没必要先花两分钟 `npm ci`。
- **`tests/trustedProxy.test.ts`**：补 3 条断言 —— XFF 最右一跳为垃圾值时退回 socket IP、
  带端口写法同样退回、合法 IPv6 仍采信。

## 已知遗留 / 未生效项

- **IPv6 CIDR 白名单仍不支持**（`ipMatchesCidr` 在 `prefix > 32` 时直接返回 false，只支持
  IPv4 CIDR 与精确地址匹配）。本次只在启动告警文案里点明「IPv6 只能写精确地址」，**没有**
  实现 128-bit 匹配。三仓一致如此，详见 `audit-2026-12-07-全仓库.md` §2.1。
- **接线层仍无集成测试**：`isTrustedProxyRequest` 的 env 读取 + `socket.remoteAddress` 组合、
  以及 `getRealClientIp` 在 HTTP 层的实际归属，仍只有纯函数单测覆盖。
- `v116`–`v121` 没有版本级审查文件，本次**没有回填**；由 `audit-2026-12-07-全仓库.md` 一次性覆盖。

## 验证

- `npx tsc --noEmit` 干净。
- `npm test` **268 / 268**（未新增测试用例，只在既有用例内加断言）。
- 变异检验：`git stash` 掉 `server/trustedProxy.ts` 退回 v122 实现 → `resolveClientIp …` 用例
  立刻红（`6 pass / 1 fail`）。
- 守卫三态实测：`0.122.0` 通过；临时改 `0.123.0` 报「缺少版本文件 + 缺少审查文件」并退出 1；
  临时改 `1.0.0` 报映射未实现并退出 1。
