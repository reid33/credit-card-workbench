# Credit Card Workbench — V1 产品与技术规格书

## 1. 项目定位与技术栈
- **项目定位**：公开开源的个人信用卡管理 Web 工作台 V1，支持直接静态部署与浏览器本地使用，内置 **100% 虚构的演示数据集**。
- **技术栈**：
  - `React 18+` + `Vite` + `TypeScript`（strict 模式）
  - `Tailwind CSS`（干净、现代、高可读性的金融看板风格，支持桌面端与移动端响应式布局）
  - `Recharts`（分类占比环形图、月度消费趋势柱状/折线图）
  - `lucide-react`（图标）
  - `xlsx` / SheetJS（解析 CSV / `.xlsx` / 旧式 `.xls`）
  - `IndexedDB`（可用原生或 `idb` 封装，实现演示库与个人库分库存储）
  - `Vitest`（`domain/` 核心财务计算与导入去重逻辑单元测试）
- **部署兼容性**：使用 `HashRouter`（或可配置 `base` 的路由），确保静态构建产物部署到根域名或子路径刷新均不 404。

## 2. 三层架构解耦
1. `src/domain/`（纯函数业务计算与校验引擎，零 UI/存储依赖）：
   - **所有金额统一使用整数分（integer cents）存储与运算**，仅在展示层格式化为人民币金额（如 `¥1,234.56`）。
   - 核心计算函数：月度消费毛额/待核实/退款/异常费用/净消费计算、跨月退款回溯与上限校验、账单剩余应还与还款状态机、大额阈值判定、非破坏性去重匹配、账单覆盖率统计、导入批次撤销依赖校验。
2. `src/storage/`（`LedgerRepository` 抽象接口 + `IndexedDbRepository` 实现）：
   - **演示库（`cc_demo_db`）与个人库（`cc_personal_db`）逻辑分库**：切换演示模式、重置演示数据绝不影响个人库；
   - 支持带 `schemaVersion` 的 JSON 全量导出与导入，导入前计算 diff 摘要，导入前自动保存恢复前快照。
   - 预留 V2 `SyncPayload` TypeScript 类型定义（含 `runId`, `executedAt`, `status`, `sourceAccount`, `syncWindow`, `coverageStatus`, `statementId`, `batchId`, `idempotencyKey`, `errorReason`）。
3. `src/ui/`（页面与组件层）：仅调用 `domain/` 与 `storage/`，不在组件内编写复杂财务口径逻辑。

## 3. 核心数据模型与严格财务规则

### 3.1 卡片（Card）
- 字段：`id`, `bankName`, `cardName`, `last4`（演示数据用虚构尾号如 `1001`–`1008`）, `creditLimitCents`, `billingDay?`, `dueDay?`, `annualFeeMonth?`（1–12）, `waiverRuleText`（如 `12次刷免`）, `waiverManualProgress?`（人工核定进度，如 `{ completed: 4, target: 12, updatedAt }`）, `tags`（多标签数组，如 `['常用']` 或 `['待换卡', '待注销']`）, `status`（`active` | `archived`，归档注销后保留全部历史流水）, `themeColor`。
- 年费展示：仅填写月份时显示“预计 X 月年费节点”，不伪造精确到天的倒计时；刷免进度同时展示「人工核定进度」与「系统内消费笔数参考」。

### 3.2 交易流水（Transaction）
- **9 种交易类型（`type`）**：
  - `expense`（消费）
  - `refund`（退款）
  - `repayment`（还款）
  - `utility_payment`（缴费，独立归类不混入普通消费）
  - `annual_fee`（年费）
  - `interest`（利息）
  - `late_fee`（违约金）
  - `installment_fee`（分期手续费）
  - `excluded`（撤销/转账/分期本金等排除项）
- **8 大消费分类（`category`）**：`餐饮`、`出行交通`、`购物`、`住宿旅行`、`订阅数码`、`医疗教育`、`家庭人情`、`其他`（允许人工修改分类并记住商户→分类偏好规则）。
- **双日期分离**：
  - `transactionDate`（`YYYY-MM-DD`）：用于月度/分类/卡片消费统计与趋势图；
  - `statementPeriod`（`YYYY-MM`）：用于账单对账与覆盖率统计。
- **双状态解耦**：
  - `sourceStatus`：`imported`（已导入）| `statement_checked`（账单已核对）
  - `reviewStatus`：`auto_pass`（小额自动通过）| `pending`（超阈值待本人核实）| `confirmed`（本人已确认）| `flagged`（疑似异常）
  - **大额核实规则**：设置页可配置阈值（默认 `30000` 分 = 300 元）和比较符（默认 `>`，可切 `>=`），界面按钮文案动态反映当前配置；**修改阈值仅影响后续新导入交易**，不自动改写历史记录（提供显式“按新规则重算历史”按钮）。
  - 待核实队列同时覆盖 `expense` 与 `utility_payment`。
- **异常费用状态**：`feeStatus`（`discovered` | `pending_check` | `resolved` | `refunded`），避免已处理费用跨月重复告警。

### 3.3 消费与退款统计口径
- **已确认消费毛额**：`type === 'expense'` 且 `reviewStatus` 为 `auto_pass` 或 `confirmed`（按 `transactionDate` 归属月份）。
- **待核实金额**：`type` 为 `expense` 或 `utility_payment` 且 `reviewStatus === 'pending'`（单列显示，不混入已确认消费毛额）。
- **退款与净消费视图**：
  - 退款默认仅留存对账，不计入消费总额；
  - 支持用户手动创建「退款关联（`RefundAllocation`）」，将一笔退款全额或部分关联至原已确认消费；
  - **跨月回溯与上限规则**：净消费视图下，已关联退款按**原消费的 `transactionDate` 所在月份**回溯扣减（退款流水本身保留实际退款日期）；单笔消费累计关联退款 ≤ 原消费金额，单笔退款累计分配 ≤ 退款金额，严禁出现负支出或超额扣减。

### 3.4 账单摘要与防重复还款（Statement & Payment）
- **账单摘要（`Statement`）**：`id`, `cardId`, `statementPeriod`, `statementBalanceCents`（本期应还）, `minimumPaymentCents`（最低还款）, `dueDate`, `remainingAmountAsOfCents?`（银行快照剩余应还）, `balanceAsOf?`（快照日期）, `coverageStatus`（`missing` | `summary_only` | `partial_details` | `complete_details`）, `sourceNote`。
- **统一还款记录（`RepaymentRecord`）**：每笔还款有唯一 `paymentId`、`statementId`、`cardId`、`amountCents`、`paidDate`、`evidenceType`（`user_declared` | `bank_confirmed`）、`note`。
  - 用户先声明还款、后导入银行入账确认时，**升级同一条 `paymentId` 的证据状态为 `bank_confirmed`**，绝不重复累加；
  - 计算剩余待还额时：若账单存在 `remainingAmountAsOfCents` 与 `balanceAsOf`，以快照剩余应还为基准，**仅扣减快照日期之后尚未反映的有效还款**；否则以 `statementBalanceCents` 减去有效还款总额；
  - 动态计算账单还款状态：`unpaid`（待还款）| `partial`（部分还款，明确显示剩余应还）| `user_marked_paid`（用户已标还清，待银行入账）| `bank_confirmed_paid`（银行已确认还清）| `unknown`（余额/状态未知）。

## 4. 五大核心页面
1. **总览驾驶舱（Dashboard）**：
   - 顶部「现在最重要的事」告警栏（临期/逾期未确认账单、部分还款余款、未处理异常费用、待核实大额）；
   - 核心 KPI 卡片：本月已确认消费毛额（支持一键切换净消费视图）、待核实金额与笔数、待还账单总额、异常费用总额；
   - 月度账单覆盖率进度条（明确展示 `完整明细 / 部分明细 / 仅摘要 / 缺失` 卡片数）；
   - 近期还款时间轴 + 8 大类消费环形图 + 近 6 个月趋势图。
2. **卡片与年费管理（Cards & Annual Fees）**：
   - 卡片网格（银行主题色、多标签、额度、年费预计月份、人工核定刷免进度 vs 系统消费笔数参考），支持新增/编辑/归档；
   - 异常费用跟踪台账（年费/利息/违约金/分期手续费状态流转）。
3. **账单与还款跟踪（Statements & Repayment）**：
   - 按账期查看各卡账单摘要、覆盖状态、银行余额快照与计算后的剩余应还；
   - 支持快捷新增账单摘要（无需逐笔明细）、录入用户声明还款、将用户声明升级为银行已入账、或补录银行余额快照。
4. **消费流水与大额核实（Ledger & Verification）**：
   - 统一流水表，多维筛选（月份/卡片/类别/类型/核实状态/来源状态）与搜索；
   - 顶部动态阈值待核实快捷入口（如“待核实交易（> ¥300）”），一键确认本人消费、标记疑似异常、修改分类并可选记住商户分类偏好；
   - 退款行支持“关联原消费”弹窗，校验金额上限与跨月提示。
5. **数据导入与备份中心（Import & Backup）**：
   - 支持 **CSV / `.xlsx` / `.xls` 文件上传** 与 **表格/Markdown 粘贴导入**（解析 Markdown 表格时自动处理 `同上` 向上继承账期/来源，以及提取 `[文本](url)` 链接显示文本）；
   - 列映射预览 + 借贷方向确认 + **文件指纹与非破坏性去重**（同日同卡同商户同金额仅高亮标记“疑似重复”，允许用户手动勾选保留或跳过，绝不自动丢弃）；
   - 导入批次管理：查看历史批次并支持**整批撤销**（撤销前检查该批次内是否存在人工确认、退款关联或还款挂载，弹窗提示并安全事务处理）；
   - 带 `schemaVersion` 的 JSON 备份导出/导入（导入前展示 diff 摘要并保留恢复前快照）。
   - 全局顶栏显式切换「演示模式（虚构数据）」与「个人模式（本地账本）」，支持一键重置演示数据。

## 5. 内置 100% 虚构演示数据集要求
严禁包含任何真实个人姓名、真实卡尾号、真实邮箱或真实消费记录。演示数据需精心构造 6–8 张虚构卡片（如“星海银行”“云帆银行”“晨光银行”等或常见银行配合 `1001`–`1008` 虚构尾号），并**完整覆盖以下验收场景**：
- 临期未确认账单 & 部分还款账单（带银行余额快照 `remainingAmountAsOf`）
- 仅摘要无明细的账单（体现覆盖率提示）
- 同日同卡同商户同金额的两笔真实消费（体现非破坏性去重场景）
- 跨月消费与退款（如上月消费 1,288 元、本月退款 1,288 元，以及当月部分退款）
- 超过默认 300 元阈值的待核实消费 + 一笔待核实缴费（`utility_payment`）
- 异常费用（利息、违约金）
- 同时带有 `待换卡` + `待注销` 多标签的卡片，以及一张已归档卡片
