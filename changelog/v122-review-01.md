# v122 代码审查 — 01

> 审查日期：2026-12-06
> 审查范围：`ab7c2b2`（v0.122.0）相对 `daaa527`（v0.121.0）的全部改动
> 结论：**可发布** —— 无阻断项；4 项非阻断问题均已定处置（3 项记入已知遗留，1 项为文档表述）

**本文件是事后补审。** `v116` 起历次发布都没有按 `AGENTS.md` 产出 `vNN-review-MM.md`，
这是流程违规（不是审查结论）。补审只针对 v122，**不回填 v116–v121** —— 那些版本的改动
已进入线上产物，事后补写只会产生「看起来审过」的伪记录。若要覆盖它们，应当走已登记的
`audit-YYYY-MM-DD-全仓库.md` 横向审查，而不是伪造版本级审查文件。

---

## 改动范围核对

`git show --stat ab7c2b2`：5 个文件，**+188 / −31**。

| 文件 | 行数 | 内容 |
| --- | --- | --- |
| `server/trustedProxy.ts` | +70 −6 | 删环回短路；新增 `parseIpLiteral` / `readClientIpHeader` / `resolveClientIp` / `CLIENT_IP_HEADER` |
| `server/server.ts` | +7 −17 | `getRealClientIp` 改为 `resolveClientIp` 三行委托 |
| `tests/trustedProxy.test.ts` | +57 −7 | 7 条用例，含环回未授权、CF 优先、非法值丢弃 |
| `package.json` | +1 −1 | 0.121.0 → 0.122.0 |
| `changelog/v122-…md` | +53 | 版本文件 |

与 `changelog/v122-cf-connecting-ip-and-no-loopback-trust.md` 的描述逐条对照：无夹带的
无关改动（未顺手改路由、未动限流阈值），也无描述了但没落地的事项。版本文件与代码**同一
提交**，符合约定。

## 审查发现

### 已确认正确

以下各点已逐条读码并实测，记录在此避免重复审查：

1. **双门控顺序正确**（`server/server.ts:121-125`）：`if (!trustProxy) return false;` 在前，
   开关关闭时**不解析任何转发头**，随后才做 `isTrustedProxyPeer(socketIp, trustedProxies)`。
   任一条件不满足都不会进入取头分支。
2. **环回放水确实删净**（`trustedProxy.ts:132-142`）：`isTrustedProxyPeer` 内只剩白名单循环，
   无 `isLoopbackIp` 短路。全仓库 grep `isLoopbackIp` 仅剩定义与测试，无授权调用点。
3. **不可信对端连头都不读**（`trustedProxy.ts:67-68`）：`return peer` 出现在
   `readClientIpHeader` 之前，不存在「先解析再判断」的路径。
4. **旧语义彻底移除**：全仓库 grep `trust proxy` / `req.ip` / `req.protocol` **0 命中**。
   这一点很关键 —— 只删 `app.set('trust proxy', 1)` 而留下依赖 `req.ip` 的代码会静默改变
   限流归属，实测确认没有残留调用点。
5. **非法 CF 值被丢弃**（实测）：`abc` → `null`、`1.2.3.4:5678` → `null`、
   `1.1.1.1, 2.2.2.2` → `null`；`[::1]` → `::1`、`::ffff:1.2.3.4` → `1.2.3.4`。
   方括号与 mapped 前缀都做了归一，不会把这两种常见写法误判成垃圾。
6. **IPv4-mapped 归一化可用**：`::ffff:172.18.0.2` 命中 `172.16.0.0/12`（实测 `true`）。
   这是 Docker 场景能否正常识别代理的关键，若此处失效则全线塌缩。

### 非阻断问题

#### 1. 信任开启但白名单未命中 → 全部客户端塌进同一个限流桶（影响最大的一条）

- **证据**：`isTrustedProxyPeer('172.18.0.2', [])` → `false`；
  同一请求 `resolveClientIp` 返回 `172.18.0.2`（代理自身 IP），`CF-Connecting-IP: 203.0.113.9`
  被完全忽略。`checkProxyRateLimit`（`server/server.ts:234-252`）严格按 IP 分桶，
  默认 30 次/60 秒。
- **影响面**：仅自托管、且 `ATLAS_TRUST_PROXY=true` 但 `ATLAS_TRUSTED_PROXIES` 未包含实际
  对端时触发（host 模式漏配 `127.0.0.1/32` 最典型）。后果不是绕过，而是**反向**的：
  全体用户共用 30 次/分钟；更麻烦的是 `v121` 加的口令渐进锁定以同一 key 记账，
  **一个人连错 4 次就会把所有人锁 60 秒**。容器部署不受影响（compose 默认 `172.16.0.0/12`）。
- **处理动作**：**没改，记入已知遗留。** 建议下一版在启动时检测「`ATLAS_TRUST_PROXY=true`
  且白名单为空 / 不含任何环回」并 `console.warn` 一次，把静默降级变成可见告警。

#### 2. IPv6 CIDR 白名单静默失效

- **证据**：`ipMatchesCidr('fd00::5', 'fd00::/8')` → `false`、`('fe80::1', 'fe80::/10')` → `false`；
  只有精确匹配可用（`('::1', '::1')` → `true`）。根因是 `prefix > 32` 直接返回 `false`，
  且 `ipv4ToUint32('fd00::5')` 为 `null`。
- **影响面**：仅影响以 IPv6 ULA 地址作为代理对端的自托管部署。写了 `fd00::/8` 会静默不匹配，
  后果同第 1 条（塌缩），**不会**产生信任放大。
- **处理动作**：**没改，记入已知遗留。** 函数注释已声明「仅支持 IPv4 CIDR」，但
  `.env.example` 没有提示，建议补一句「IPv6 只能写精确地址，不支持前缀长度」。

#### 3. XFF 兼容回退分支不校验字面量

- **证据**：`resolveClientIp` 在 CF 头缺失/非法时取 `hops[hops.length - 1]` 并直接
  `normalizeIp`，未走 `parseIpLiteral`。实测 `x-forwarded-for: abc` → 限流 key `"abc"`、
  `1.2.3.4:5678` → `"1.2.3.4:5678"`。这与 `parseIpLiteral` 注释里「垃圾值不得成为限流 key」
  的目标不一致。
- **可达性**：需要「对端可信」且「最右一跳由上游追加」两个前提同时成立。当前 nginx 用
  `proxy_set_header X-Forwarded-For $remote_addr` 覆写，且 CF 头优先命中，因此**现网不可达**；
  只有接入会追加 XFF 的第三方代理时才暴露为「轮换垃圾值即可换桶」。
- **处理动作**：**没改，记入已知遗留。** 建议随旧 nginx 兼容分支一起收敛：回退分支也走
  `parseIpLiteral`，失败则落回 peer。

#### 4. 重复 CF 头的注释与实现不符（表述问题）

- **证据**：`readClientIpHeader` 注释写「重复头（数组）视为不可信」，实测数组时它确实返回
  `null`，但 `resolveClientIp` 随后**继续走 XFF 分支**并返回 `203.0.113.7` —— 即「不采信该头」
  而非「整条请求不可信」。两者语义不同。
- **影响面**：行为本身不危险（仍以对端可信为前提，且 nginx 覆写不会产生数组），纯属注释
  误导后来者。
- **处理动作**：**没改，记入已知遗留**（改注释即可，无需改行为）。

#### 5. 接线层没有集成测试

- **证据**：`tests/trustedProxy.test.ts` 7 条全部是纯函数单测；
  `isTrustedProxyRequest` 的「env 读取 + `socket.remoteAddress`」组合、以及 `getRealClientIp`
  在 HTTP 层的实际归属，均无断言。v121 的 `sessionAuthGuard.test.ts` 起真实服务，但只覆盖
  口令锁定，不覆盖 IP 解析。
- **影响面**：解析逻辑正确但接线错（例如传错 `trusted` 参数）时，现有测试仍全绿。
- **处理动作**：**没改，记入已知遗留。**

### 阻断问题

无。

## 验证记录

| 项 | 结果 |
| --- | --- |
| `npx tsc --noEmit` | 干净，无输出 |
| `npm test`（2026-12-06 复跑） | **268 / 268**，`# fail 0` |
| CI `47657615121` | `success`（含 typecheck / build / audit-lock 步骤） |
| Pages `47657615199` | `success` |
| 变异检验（上轮记录） | 把环回短路加回 `isTrustedProxyPeer`，`未配置白名单时谁都不信` 立刻红 |
| 审查探针 | 4 组实测（IPv6 白名单 / 白名单未命中 / XFF 垃圾值 / `parseIpLiteral` 严格性），脚本为一次性，已删除 |

审查用的探针脚本未入库：它只用于取证，不属于测试资产。
