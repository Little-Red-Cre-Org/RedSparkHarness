# Benchmark 全量运行方差记录

## 观察

- 完整 `pnpm run test:bench` 第 1 次：`request-history` median 331.374ms > 297ms；Session-open 17/17、browser 通过。
- 完整 `pnpm run test:bench` 第 2 次：`request-history` median 319.745ms > 297ms；Session-open 17/17、browser 通过。
- 单独 `-t request-history`：median 292.173ms，通过。
- 单独运行完整 `agent-continuation.bench.ts`：request-history median 283.648ms，10/10 通过。

## 判断

失败只在浏览器 benchmark 之后的全量顺序中复现；单独 owner 文件稳定通过。当前 AMD Ryzen 9 7940HX 机器在长 browser benchmark 后出现负载/频率波动，最符合本地机器测量环境差异。产品与 benchmark 源码在本轮未改，不能把该结果认定为代码回归。

保留 297ms 预算，不放宽门禁。CI/参考机仍以既有标定为准；本地报告同时保留全量失败与隔离通过证据。

置信度：B（强证据，仍有机器频率/温度未知）。
