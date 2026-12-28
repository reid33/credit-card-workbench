# Credit Card Workbench（信用卡管理工作台）

一个面向个人用户的开源信用卡管理 Web 工作台 V1。它是一个可静态部署的 React SPA，使用浏览器 IndexedDB 保存本地账本，内置 100% 虚构演示数据。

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
- 总览页提供毛额/净消费切换、动态待核实金额、账单覆盖率、还款时间轴与 Recharts 图表。
- 卡片页支持新增、编辑、归档、多标签、年费月份和人工刷免进度；异常费用可在台账中流转状态。
- 账单页支持仅摘要建档、银行余额快照、用户声明还款，以及通过相同 `paymentId` 升级为银行已入账。
- 流水页支持月份、卡片、分类、类型、双状态和文本筛选；可确认大额、标记异常、修改并记住商户分类、关联跨月退款。
- 导入中心支持 CSV / XLSX / XLS 与表格、Markdown 粘贴，解析「同上」和 Markdown 链接；疑似重复只标记，由用户决定是否保留。JSON 备份恢复会先展示 diff，并保留恢复前快照。

所有财务金额在 `src/domain/` 中使用整数分运算，UI 只负责格式化展示。产品规格见 [SPEC.md](./SPEC.md)。
