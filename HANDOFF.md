# 消费全景 · SpendLens 交接记录

## 第二轮升级

- 首页为消费总览，主导航共五项。信用卡中心包含卡片与年费、账单与还款、返现计算器；旧 `/#/statements` 跳转到 `/#/cards?tab=statements`。
- 新增 7 笔虚构聚合商户消费，演示库现有 227 笔消费、234 笔流水。旧版演示库可在演示模式中重置后体验，重置会替换旧的演示库修改。
- 分类学习兼容 `merchantRules`。规则命中仅计入自动归类的新增、保留导入和回溯记录；手工指认、预览、跳过的重复行不计入。回溯只处理待归类普通消费。
- Pulse 使用独立的年度签账上限和流动支付加码上限；2027 参考方案按月回赠额封顶。金额以整数分、比例以基点计算。
- 改动文件：`index.html`、`README.md`、`LICENSE`；`src/domain/` 下 `types.ts`、`index.ts`、`importers.ts`、`categoryLearner.ts`、`cashback.ts` 和后两者的测试；`src/storage/demoData.ts`；`src/ui/` 下 `App.tsx`、`components.tsx`、`pages.tsx`、`CategoryTools.tsx`、`CashbackCalculator.tsx`、`AnalyticsPage.tsx`、`LargeExpenses.tsx`、`analyticsCharts.tsx`、`analytics.css`。

### 第二轮验证结果

依次运行 `npm test`（5 个文件，原 29 项与新增 18 项共 47 项通过，0 失败）、`npx tsc --noEmit`（0 错误）、`npm run build`（构建成功，0 错误）。`tsc --noEmit -p tsconfig.app.json` 也已通过。

### 宿主机复验建议

1. 选择「星澜汇」关键词并勾选回溯，初始 7 笔队列应剩 4 笔，规则库命中 2 次。再手工新增或导入同类消费，查看预览标记和命中计数。
2. 在 `/#/cards?tab=cashback` 输入 ¥920，默认汇率、云闪付、额度充足时应净得 ¥40.48；两项额度耗尽后改用微信，应为 -¥23.92 并提示亏损。
3. 重点复查 967px 年度摘要条、原生卡片选择器居中、堆叠图图例与日/月轴间距。第二轮按约定由宿主机负责浏览器巡检。

---

# 第一轮记录（以下数据及验证结果仅对应第一轮）

## 已完成

- 新增 `/#/analytics`，驾驶舱入口沿用所选月份及毛额 / 净额口径。支持月环比、全年同比、同截止月 YTD 和相邻 6 / 12 个月对比，可下钻月份、分类、卡片和具体流水。
- 按交易日和整数分汇总已确认或自动通过的普通消费。净额按原消费回溯关联退款，全退不计笔数；大额统计使用当前口径，待核实和异常只列示。临时阈值不改系统设置。
- 演示库覆盖 2025-01 至 2026-12，220 笔消费、227 笔流水，保留原验收场景。修复流水阈值插值、窄屏操作列、切页回顶。

## 改动文件

- `src/domain/analytics.ts`、`src/domain/index.ts`：分析纯函数和导出。
- `src/domain/analytics.test.ts`、`src/domain/demoAnalytics.test.ts`：分析边界、演示数据和原月度口径一致性测试。
- `src/storage/demoData.ts`：确定性生成器和跨年退款等样例。
- `src/ui/App.tsx`、`src/ui/components.tsx`、`src/ui/pages.tsx`：路由、导航、驾驶舱和流水筛选核实。
- `src/ui/AnalyticsPage.tsx`、`src/ui/analyticsCharts.tsx`、`src/ui/LargeExpenses.tsx`：分析面板、交互图表、大额分布与清单。
- `src/ui/analytics.css`、`src/styles.css`：看板和流水响应式布局。

## 验证结果

- `npm test`：3 个测试文件，原有 15 项及新增 14 项均通过，0 失败。
- `npx tsc --noEmit`、`npm run build`、`git diff --check`：通过。
- 本地临时 Chromium + Playwright 巡检：320、390、768、800、960、1280、1440px 视口抽查无整页横向溢出；检查口径联动、年度趋势、分类下钻、临时阈值、核实与流水定位、回顶和双库切换。浏览器控制台无报错，临时浏览器工具已清理。

## 后续

无待实现项。浏览器若已保存旧演示库，需在演示模式点「重置演示数据」载入新样本；此操作会替换旧演示库中的修改，个人库独立。未提交、推送或发布。
