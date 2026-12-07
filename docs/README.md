# AI 智切产品文档总索引

2026-11-26 · v2.0 · 研发、协作、交接与作品集基线。

以当前源码、阶段报告、项目试用反馈和公开竞品资料为依据。源码可见、本地测试、历史线上实证、待核实和规划分别标注。生产版本以 Railway 部署记录为准。建议目标与责任角色待团队评审。

| 编号 | 生命周期 | 正式文档 |
|---|---|---|
| 01 | 产品定位与战略规划 | [定位与成功标准](<01_产品定位与战略规划/01_定位与成功标准.md>) · [战略选择与决策门槛](<01_产品定位与战略规划/02_战略选择与决策门槛.md>) |
| 02 | 市场研究与竞品分析 | [竞品对照与验证计划](<02_市场研究与竞品分析/01_竞品对照与验证计划.md>) · [竞品同题验证执行稿](<02_市场研究与竞品分析/02_竞品同题验证执行稿.md>) · [市场假设与验证](<02_市场研究与竞品分析/03_市场假设与验证.md>) |
| 03 | 用户调研与需求管理 | [需求台账与验收关联](<03_用户调研与需求管理/01_需求台账与验收关联.md>) · [用户证据与访谈执行稿](<03_用户调研与需求管理/02_用户证据与访谈执行稿.md>) |
| 04 | PRD 与产品原型 | [主流程与剪辑助手方案](<04_PRD与产品原型/01_主流程与剪辑助手方案.md>) · [核心页面原型与业务状态](<04_PRD与产品原型/02_核心页面原型与业务状态.md>) |
| 05 | AI 能力与技术架构 | [架构与模型选型](<05_AI能力与技术架构/01_架构与模型选型.md>) · [对象关系与接口交接](<05_AI能力与技术架构/02_对象关系与接口交接.md>) |
| 06 | Prompt 与工作流管理 | [Prompt注册表与发布规则](<06_Prompt与工作流管理/01_Prompt注册表与发布规则.md>) · [工作流执行与变更审批](<06_Prompt与工作流管理/02_工作流执行与变更审批.md>) |
| 07 | 模型评测与 Badcase 管理 | [评测方案与问题库](<07_模型评测与Badcase管理/01_评测方案与问题库.md>) · [实测证据与回归样本](<07_模型评测与Badcase管理/02_实测证据与回归样本.md>) |
| 08 | 项目进度与过程管理 | [路线图与风险台账](<08_项目进度与过程管理/01_路线图与风险台账.md>) · [交接与决策记录](<08_项目进度与过程管理/02_交接与决策记录.md>) |
| 09 | 测试验收与版本上线 | [验收矩阵与上线手册](<09_测试验收与版本上线/01_验收矩阵与上线手册.md>) · [版本证据与线上核验](<09_测试验收与版本上线/02_版本证据与线上核验.md>) |
| 10 | 数据分析与产品迭代 | [指标字典与埋点计划](<10_数据分析与产品迭代/01_指标字典与埋点计划.md>) · [业务数据基线与实验计划](<10_数据分析与产品迭代/02_业务数据基线与实验计划.md>) |
| 11 | 项目复盘与经验沉淀 | [试用期复盘与行动项](<11_项目复盘与经验沉淀/01_试用期复盘与行动项.md>) · [项目经历与作品集素材](<11_项目复盘与经验沉淀/02_项目经历与作品集素材.md>) |

## 文档管理规则

一级目录保持 01–11。二级文件采用 `NN_中文主题.md`。新增同类文件沿用序号，已引用文件保留路径。文档维护日期、版本、关联编号、责任角色和证据状态。需求 REQ 关联验收 QA，模型问题 BC 关联 Prompt PR 与评测 EVAL。

需求评审更新 03–04，技术与模型变更更新 05–07，上线更新 08–09，迭代和复盘更新 10–11。缺数据标未采集，未实测标待验证。新项目可复制本目录结构并替换项目内容。

## 源码、原型与历史资料

- [安装与运行](../README.md) · [Web 路由](../apps/web/src/main.tsx) · [服务端 API](../apps/server/src/index.ts)
- [中文包装原型](design/chinese-packaging-mockup.html) · [原型说明](design/chinese-packaging-review.md)
- 策略与设计 · [bilingual-editor-stage-report](bilingual-editor-stage-report.md) · [brand-ratio-background-font-fix](brand-ratio-background-font-fix.md) · [chinese-packaging-stage-report](chinese-packaging-stage-report.md) · [editing-stage-1-report](editing-stage-1-report.md) · [editor-refinement-stage-report](editor-refinement-stage-report.md) · [framing-restoration](framing-restoration.md) · [news-text-layout-fix](news-text-layout-fix.md) · [phoenix-ai-editing-plan](phoenix-ai-editing-plan.md) · [title-outline-update](title-outline-update.md)
- AI与评测 · [asr-stage-report](asr-stage-report.md) · [deepseek-title-integration](deepseek-title-integration.md) · [highlight-live-text-check](highlight-live-text-check.json) · [highlight-real-video-fix-check](highlight-real-video-fix-check.json) · [highlight-recommendation-spec](highlight-recommendation-spec.md) · [highlight-stage-report](highlight-stage-report.md)
- 套框、配乐与渲染 · [autoframe-stage-report](autoframe-stage-report.md) · [render-performance-fix](render-performance-fix.md) · [review-bgm-stage-report](review-bgm-stage-report.md)

历史报告保留原路径。历史规格与当前代码有冲突时，以本基线和源码核对。
