# 消费全景 · SpendLens

个人消费全景与用卡指挥台。可静态部署的 React SPA，使用浏览器 IndexedDB 保存本地账本，内置 2025–2026 年的 100% 虚构演示数据。已有旧版演示库时，可在演示模式点击「重置演示数据」载入新样本（会替换此前的演示库修改）。

## 开发

```bash
npm install
npm run dev
```

生产构建：

```bash
npm run build
npm run preview
```

## Google Cloud Run 部署

项目使用多阶段 Docker 构建：Node 负责生成静态文件，nginx 负责在 Cloud Run 上监听平台注入的 `PORT`（默认 `8080`）并提供 SPA fallback 与 `/healthz`。

```bash
gcloud run deploy credit-card-workbench \
  --source . \
  --region asia-east1 \
  --allow-unauthenticated
```

也可以先在本地构建并运行容器：

```bash
docker build -t credit-card-workbench .
docker run --rm -p 8080:8080 credit-card-workbench
```

打开 `http://localhost:8080/`，或用 `curl http://localhost:8080/healthz` 检查容器健康状态。

自动化测试与类型检查：

```bash
npm test
npx tsc --noEmit
```

## 功能说明

- 顶栏可在「演示模式」和「个人模式」间切换。两者分别使用 `cc_demo_db` 与 `cc_personal_db`，演示数据全部为虚构内容。
- **消费总览**（`/#/`）显示本月及本年消费、环比和同比、大额与异常提醒、待归类入口及近期账单。
- **深度消费分析**（`/#/analytics`）按毛额或退款后净额查看月度、年度和滚动趋势，支持卡片筛选、分类下钻、金额分布、商户排行与大额透视。
- **消费流水**（`/#/ledger`）支持手工新增、筛选核实、跨月退款关联及分类学习规则库。在总览、分析或流水页点击「模糊消费待归类」，可只确认本笔，或学习完整商户名、关键词并选择回溯历史模糊消费。新导入和手工新增均优先匹配精确规则，再匹配最长关键词。规则随本地账本备份，分类与大额核实状态相互独立。
- **信用卡中心**（`/#/cards`）汇集卡片与年费、账单与还款、返现计算器。支持余额快照及同一 `paymentId` 证据升级，旧 `/#/statements` 入口仍可使用。
- **返现计算器**（`/#/cards?tab=cashback`）按汇丰 Pulse 内地/澳门经典 4.4% 预设、2027 参考方案或自定义加码测算。设置 RMB/HKD 金额、汇率、已用额度与通道，对比 Pulse 和两张可调虚拟卡的净收益。经典版上限按签账金额，2027 参考版按月度回赠金额；微信、支付宝单笔超过 ¥200 按整笔 3% 测算手续费。
- 导入中心支持 CSV / XLSX / XLS 与表格、Markdown 粘贴，解析「同上」和 Markdown 链接；疑似重复只标记，由用户决定是否保留。JSON 备份恢复会先展示 diff，并保留恢复前快照。

财务金额在 `src/domain/` 中使用整数分运算。初版产品规格见 [SPEC.md](./SPEC.md)。

## 开源协议

采用 [MIT License](./LICENSE)。Copyright (c) 2026 SpendLens Contributors.
