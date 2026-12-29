# 财务全景 · SpendLens 交接记录

## 精雕细琢第 1 轮：统一待办、信用卡收益与财富变化

### 已完成

- 总览、顶栏通知、信用卡中心共用按优先级和期限排序的待办。演示日固定为 2026-12-29，初始 20 项，P0 包括两张逾期账单与晨光备用卡 ¥0.50 差额。补录有欠款的过期账单后，缺失提醒会变成逾期提醒。刷免节点按年费月月初预警，可从待办更新进度。
- `/#/cards?tab=rewards` 管理 3 个虚构积分池、6 项虚构权益。积分不入家庭净资产；兑换按整步扣分，实际金额单独记录；使用权益按当日认可价值记一次节省。`?tab=value` 汇总实际回赠、兑换、节省和扣回后的费用，当前潜在价值和管理负担独列。
- `?tab=cashback` 展示六种场景和单笔推荐。卡片规则与额度可编辑，个人卡需先设置规则。单笔按首个关联池的新增整步积分计价，原有余额不重复计收益。记账带入推荐卡、人民币金额与场景，沿用正常核实流程。
- `/#/assets` 显示本月归因与投资政策。只将上月有同币种、同成本基线的非现金持仓市值差计为估值变动。无法核实部分列「待解释变动」，缺上月快照留空。配置以基点保存，合计必须为 100%。
- 备份升级至 `schemaVersion: 3`，v1 生成分录，v2 保留有效分录；旧库新增集合缺省为空，不植入样本。恢复原样保存已校验快照，日常编辑才更新本月快照。备份预览含积分池、权益、实际收益、投资目标计数。

### 改动文件

- `src/domain/`：新增 `tasks.ts`、`points.ts`、`benefits.ts`、`recommendation.ts`、`cardValue.ts`、`wealthPolicy.ts` 及六份同名 `.test.ts`；更新 `types.ts`、`index.ts`、`assets.ts`、`calculations.ts`、`cashback.ts`、`accounts.test.ts`。
- `src/storage/`：`demoData.ts`、`indexedDbRepository.ts`、`indexedDbRepository.test.ts`、`repository.ts`。
- `src/ui/`：`App.tsx`、`context.tsx`、`components.tsx`、`pages.tsx`、`TaskCenter.tsx`、`CardEntry.tsx`、`CardFollowUp.tsx`、`CardRewards.tsx`、`CashbackCalculator.tsx`、`CategoryTools.tsx`、`AssetsPage.tsx`、`CardCenter.test.tsx`。根目录 `README.md`、`HANDOFF.md`。

### 验证与下一步

- 按顺序通过 `npm test`（24 个文件，原有 93 项保留，新增 29 项，合计 122 通过、0 失败）、`npx tsc --noEmit`（0 错误）、`npm run build`（2052 个模块，0 错误）。原备份测试更新了导出版本与未知版本断言。`git diff --check` 通过。
- 自动化使用内存存储与模拟 DOM。宿主机复验顶栏通知、窄屏子标签和表格、实际 IndexedDB 刷新及备份恢复。已有演示库若想查看新样本，先备份再重置演示数据；重置会替换原演示库修改。

---

## 第四阶段：银行分账户、业务单据、口语记账与独立稽核

### 已完成

- `/#/accounts`、`/#/assets`、`/#/audit` 共用「账户与资产」导航。口语记账入口在总览和账户页。`/#/import` 提供四平台采集指南和标准消费 CSV。解析、预览、分录与备份均在本地完成。
- v2 账本持久化单据和借贷行。v1 按原单迁移，银行账户、收入、划转缺省为空。消费沿用 `cardId` 作为支付工具键，银行与信用卡 ID 不可重叠。还款和银行扣款共享一个来源；补关联旧还款沿用同一 paymentId。新还款应晚于账单余额快照且不得超过待还。
- 虚构演示样本含三个银行账户、两年工资与分红、长辈赠与、转存及两笔还款。按 2026-12-28 的独立快照，晨光备用卡账面 ¥4,800.00，快照 ¥4,799.50；其余两户对平。旧演示库请先备份再重置演示数据以载入新样本。

### 改动文件

- `src/domain/`：`types.ts`、`index.ts`、`accounts.ts`、`journal.ts`、`assets.ts`、`workLedger.ts`、`nlpParser.ts`、`auditEngine.ts`；测试 `accounts.test.ts`、`nlpParser.test.ts`、`auditEngine.test.ts`、`assets.test.ts`（两处单项资产场景改用无银行的测试输入，原断言保留）。
- `src/storage/`：`demoData.ts`、`indexedDbRepository.ts`、`repository.ts`。
- `src/ui/`：`AccountsPage.tsx`、`AccountsPage.test.tsx`、`AuditPage.tsx`、`QuickBooking.tsx`、`CollectionGuide.tsx`、`App.tsx`、`components.tsx`、`pages.tsx`、`AssetsPage.tsx`、`AnalyticsPage.tsx`、`CategoryTools.tsx`、`EntitiesPage.tsx`、`LargeExpenses.tsx`、`SpendingInsights.tsx`、`WorkLedger.tsx`、`analyticsCharts.tsx`、`analytics.css`。根目录 `README.md`、`HANDOFF.md`。

### 验证与下一步

- 按顺序通过 `npm test`（16 个文件，原有 72 项 + 领域新增 19 项 + jsdom / CSV 新增 2 项，共 93 项通过，0 失败）、`npx tsc --noEmit`（0 错误）、`npm run build`（`tsc -b` 和 Vite 构建成功，2042 个模块）。`npx tsc --noEmit -p tsconfig.app.json`、`git diff --check` 也通过。存储验证使用内存后端，未启动浏览器。
- 宿主机复验 1280px 顶栏与窄屏、图表和弹窗；在真实 IndexedDB 刷新后检查整批撤销、个人库隔离、旧备份迁移与新备份恢复。可在稽核页点击晨光差额，独立录入正确快照后重新全面稽核。

---

## 第四轮：主体账本与单位往来专项

### 已完成

- `/#/entities` 提供六类人物、爱车及自定义实物主体，支持年度对比、12 个月分布、按月下钻、毛额/净额切换。实物与人物正交，家庭消费总额不叠加实物。导入、手工新增、分类学习和回溯共用主体字段。
- `/#/entities?tab=work` 按原消费金额记录垫付。总览、分析、历史诊断、主体和应急金支出基数均剔除单位消费，信用卡实际负债保留。划转与撤回不改交易日、账期和核实状态。全额报销单据关联原垫付，状态切换与表单入账共用一次核销逻辑。独立历史入账不核销当前明细。
- 大额透视默认 > ¥1,000，可切换 > ¥300，不改系统导入核实阈值。诊断对比上期、上年同期与过去 24 个月有记录的月份均值。卡片筛选仅留原生箭头，配置环形图禁用扇区动画。
- 新增的演示消费与单位往来均为虚构。旧演示库可先备份后重置载入新样本；旧个人账本缺省的专项数组按空数组读取。

### 改动文件

- `src/domain/`：`types.ts`、`workLedger.ts`、`entities.ts`、`calculations.ts`、`categoryLearner.ts`、`importers.ts`、`analytics.ts`、`diagnostics.ts`、`index.ts`；`workLedger.test.ts`、`entities.test.ts`、`diagnostics.test.ts`、`assets.test.ts`、`demoAnalytics.test.ts`。
- `src/storage/`：`demoData.ts`、`indexedDbRepository.ts`。
- `src/ui/`：`EntitiesPage.tsx`、`WorkLedger.tsx`、`EntitiesPage.test.tsx`、`App.tsx`、`components.tsx`、`pages.tsx`、`CategoryTools.tsx`、`AnalyticsPage.tsx`、`SpendingInsights.tsx`、`LargeExpenses.tsx`、`analyticsCharts.tsx`、`analytics.css`。另有 `src/styles.css`、`README.md`、`HANDOFF.md`。

### 验证与下一步

- 依次通过 `npm test`（12 个文件，72 项通过、0 失败，本轮新增 9 项）、`npx tsc --noEmit`（0 错误）、`npm run build`（2034 个模块，0 错误）。`tsc --noEmit -p tsconfig.app.json`、`git diff --check` 通过。专项联动测试使用 Node/jsdom，未启动浏览器。
- 由宿主机复验 1280px 单行导航、窄屏布局、原生箭头、资产配置切换、爱车插画和主体分月下钻。初始单位专项含 5 笔往来：备用金 ¥1,000、垫付 ¥2,481、已报销 ¥1,380、待报销 ¥1,101、结余 −¥101。建议在真实 IndexedDB 中复验划转、报销后刷新、撤回和备份恢复。

---

## 第三轮：家庭财务管理

### 已完成

- 财务总览、六项主导航和 `/#/assets` 已接通。演示库以 2026-12 为本月，含 9 笔虚构持仓与 2025-01 至 2026-12 的快照。按原币整数分保存，固定参考汇率逐笔折算，净资产扣除全部已录入账单的动态待还额。高流动性现金按近 6 个月有净消费月份的月均刚性支出计算覆盖月数。
- 消费分类、性质与受益人可同时指认、学习及回溯，保留手工指认；导入预览不计命中。分析和诊断复用原有交易日、确认状态、退款上限与卡片筛选口径。家庭看板可按成员展开明细，临时大额阈值同时影响两期日常基线。
- 每日柱与上月虚线共用从两组单日分值计算的线性刻度，关闭日图插值动画。卡片选择器仅保留自定义箭头。

### 改动文件

- `src/domain/`：`types.ts`、`categoryLearner.ts`、`importers.ts`、`analytics.ts`、`diagnostics.ts`、`assets.ts`、`index.ts`；`categoryLearner.test.ts`、`demoAnalytics.test.ts`、`diagnostics.test.ts`、`assets.test.ts`。
- `src/storage/`：`demoData.ts`、`indexedDbRepository.ts`、`repository.ts`，含旧库补空数组、快照更新与 JSON 恢复校验。
- `src/ui/`：`App.tsx`、`components.tsx`、`pages.tsx`、`CategoryTools.tsx`、`AnalyticsPage.tsx`、`SpendingInsights.tsx`、`LargeExpenses.tsx`、`analyticsCharts.tsx`、`analytics.css`、`AssetsPage.tsx`、`analyticsCharts.test.tsx`、`AssetsPage.test.tsx`。
- 根目录与样式：`src/styles.css`、`index.html`、`vitest.config.ts`、`README.md`、`HANDOFF.md`。

### 验证与下一步

- 依次通过 `npm test`（9 个文件、63 项通过、0 失败，含新增 16 项）、`npx tsc --noEmit`（0 错误）、`npm run build`（`tsc -b` 与 Vite 构建成功）。`tsc --noEmit -p tsconfig.app.json`、`git diff --check` 也已通过。Node/jsdom 验证了持仓增删改查、快照联动和图表 SVG 坐标；存储测试使用仓库的内存后端。本轮未启动浏览器。
- 宿主机复验：旧演示库如需载入新样本，请先备份，再在演示模式重置（替换旧演示库修改）。检查 12 月 4 日柱高（毛额 ¥1,288，净额 ¥1,258）、11 月同日虚线、选择器单箭头和窄屏六项导航。修改持仓或记录还款后，核对总览、资产页和本月趋势端点；再切换个人库核对隔离。

---

以下为前两轮历史记录。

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
