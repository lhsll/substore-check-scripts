# Sub-Store 节点检测脚本（http-meta / Node.js 版）

来源：[xream/scripts](https://github.com/xream/scripts) 的 `surge/modules/sub-store-scripts/check/http_meta_availability.js` 与 `http_meta_gpt.js`（GPL-3.0，随原仓库）。
本仓库是 **N1（OpenWrt aarch64）上实测调过的副本**，跟上游的差别只有 3 处：

1. **端口跳跃归一化**：`ProxyUtils.produce()` 之后把 `ports` 的 `35000:39000` 转成 `35000-39000`（不转的话 http-meta 里的 mihomo 会报 `Parse config error: invalid range`，赔钱机场整组起不来）。
2. `/start` 的控制调用显式 `timeout: 20000`（原版和节点测试共用 `$arguments.timeout`，1s 会误杀）。
3. `/stop` 的调用也加了 `timeout: 20000`。

## Sub-Store 里怎么用

节点操作 → 添加操作 →「脚本操作」→ 选 **远程链接**，粘贴下面链接（`#` 后面是参数，可按需改）：

- 节点测活：`http_meta_availability.js`
- GPT 检测：`http_meta_gpt.js`

运行前提：
- Docker 版用 `-http-meta` 镜像（`xream/sub-store:<版本>-http-meta`），http-meta 默认监听 `127.0.0.1:9876`；
- 参数建议：`http_meta_start_delay=8000`（多个订阅并发起 mihomo，3s 不够）、`timeout=3000`（节点测试 1s 太紧）；
- 月之暗面的 `*.private.nowhere-backend.xyz` 域名需要在 http-meta 的 `tpl.yaml` 里配好 `proxy-server-nameserver` / `nameserver-policy`（指向私有 DoH），否则全 timeout。
