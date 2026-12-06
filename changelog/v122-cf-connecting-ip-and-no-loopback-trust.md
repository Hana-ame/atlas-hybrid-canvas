# v0.122.0 — 客户端 IP 改读 CF-Connecting-IP，环回不再隐式可信

## 1. 起因

两条旧假设都不成立：

1. `isTrustedProxyPeer` 对 `127.0.0.0/8` / `::1` 无条件返回 true。本机任意进程
   （含被 SSRF 打中的同机服务、任何能连 8787 的租户进程）都能伪造转发头，
   拿到一份"可信代理"的待遇。对本地地址额外放水没有任何安全收益。
2. `getRealClientIp` 取 `X-Forwarded-For` 的**最右一跳**。多层代理下"右起第几跳"
   极易算错，而这里一旦算错就是限流与口令锁定的绕过。

## 2. 变更

- **`server/trustedProxy.ts`**
  - `isTrustedProxyPeer` 删除环回短路，只剩"命中 `ATLAS_TRUSTED_PROXIES`"一条路径。
  - 新增 `CLIENT_IP_HEADER = 'cf-connecting-ip'`、`parseIpLiteral`、`readClientIpHeader`、
    `resolveClientIp`。
    - `parseIpLiteral` 只接受 `net.isIP` 认可的裸地址：域名、逗号多值、带端口、
      超长串一律 null（不会把垃圾写进限流 key 或审计日志）。
    - `resolveClientIp` 全流程：对端不可信 → 只返回 socket IP（头连读都不读）；
      可信 → **CF-Connecting-IP 优先**；非法则退回 XFF 最右一跳；再退回 socket IP。
  - `isLoopbackIp` 保留但标注"仅用于诊断，不参与信任判定"。
- **`server/server.ts`**：`getRealClientIp` 改为 `resolveClientIp({...})` 的三行委托，
  不再内联 XFF 解析。
- **`tests/trustedProxy.test.ts`**：7 条用例，覆盖"未配白名单时环回也不可信"、
  "环回必须显式写 `127.0.0.1/32`"、CF 头的严格解析、CF 压过 XFF、非法 CF 回退。

## 3. 为什么选 CF-Connecting-IP 而不是继续用 XFF

- 单值头，没有"第几跳"的语义歧义，不需要 split/join；
- nginx 用 `proxy_set_header CF-Connecting-IP $remote_addr;` 覆写写入，
  客户端自带的同名头会被覆盖，进不来；
- 名字即契约：看到它就知道"这是代理给的权威值"，而不是"一串待推敲的链"。

XFF 仍作为**兼容回退**保留，只为尚未升级的 nginx；两条路径都以"对端在白名单内"为前提。

## 4. 运维注意

环回不再是隐式例外。**host 模式**（nginx 与 atlas 同机、经 `127.0.0.1:8787` 连接）
必须显式配置：

```
ATLAS_TRUSTED_PROXIES=127.0.0.1/32,::1
```

compose 默认值 `172.16.0.0/12` 覆盖容器网络，无需改动。

## 5. 验证

- `npx tsc --noEmit` 干净。
- `npm test` **268/268**。
- 变异（把 `isTrustedProxyPeer` 的环回短路加回去）：`未配置白名单时谁都不信` 立刻红。
