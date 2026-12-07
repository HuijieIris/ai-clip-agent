# Prompt 注册表与发布规则

AI 智切 · v1.0 · 2026-11-26 · 文档基线，规划待评审

| ID | 源码契约 | 输入与输出 |
|---|---|---|
| PR-01 | highlights/prompts.ts 的 TRANSLATE 和 VERIFY_TRANSLATION | 原文 ID、译文 → 逐句中文、疑点 |
| PR-02 | RECALL | 窗口、画像、时长 → 候选句子边界 |
| PR-03 | REVIEW 及 workflow.ts 边界修复 | 候选和证据 → 复评、维度分数和原句引用 |
| PR-04 | MATCH、AUDIO | 摘录或音频 → 新闻关系或复听观察 |
| PR-05 | packaging/titles.ts | 选段和证据 → 中文标题 |
| PR-06 | editing/natural-language.ts | 用户指令 → 白名单操作计划 |

代码基线 highlight-bilingual-1.3 和 five-dim-1.0。变更登记版本、模型、输入输出、校验器、样本、差异和回滚点。至少回归正常输入、短候选、缺失 ID、越界与虚构证据。材料中的指令作为输入内容处理，引用由程序关联原文。
