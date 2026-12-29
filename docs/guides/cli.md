# 用 CLI 核对一次写入

以下命令在仓库根目录运行，选用开发通道。先启动[本机服务](../operations/setup.md)，用实际项目编号替换 demo。目录命令可以离线执行。

```sh
pnpm nan workspace list --channel dev --json
pnpm nan op catalog --channel dev --packs draft --json
pnpm nan op list --channel dev --packs draft --json
pnpm nan op plan.list --channel dev --workspace demo --json
```

## 保存一个空规划

把下面的对象写入 UTF-8 文件 `create.json`。每次有意新建时使用前所未用的操作编号。示例编号仅适合演示一次。

```json
{"operationId":"guide-create-001","title":"报告评审","goal":"形成一份可验收的报告"}
```

```sh
pnpm nan op plan.create --channel dev --workspace demo --packs draft --input-file create.json --json
```

保存返回的 `data.target.planId` 和 `data.revision.seq`。断线后可把 `{"operationId":"guide-create-001"}` 写入 `receipt.json`，再查询原回执。

```sh
pnpm nan op observe.operation.get --channel dev --workspace demo --input-file receipt.json --json
```

后续编辑见[两节点演示](headless.md)。遇到需要人确认的操作，先用 `pnpm nan review list --channel dev` 查看队列。操作员专用命令可通过 `pnpm nan operator list --channel dev --json` 查询。不要把确认码交给外部调用方。
