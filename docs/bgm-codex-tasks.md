# BGM 智能选歌 —— Codex 分阶段任务提示词

使用方法：按顺序把每个阶段的提示词复制给 Codex。每个阶段完成、测试通过、`git commit` 之后再进行下一阶段。
第 0 段是公共背景，**每个阶段都要连同第 0 段一起发送**（或者在 Codex 的同一个会话里只发一次）。

---

## 第 0 段：公共背景（每次都附上）

```
项目：AI智切（monorepo，bun 管理）。前端 apps/web（React + TS），服务端 apps/server（TS），文档在 docs/。
现有 BGM 相关代码：apps/web/src/pages/ReviewMusic.tsx、ReviewPage.tsx、apps/web/src/api.ts、
apps/server 中的 music 相关逻辑，以及 apps/server/tests/music-api.test.ts、music-render.test.ts。

总体目标：根据视频片段内容，AI 自动选择有网感的 BGM 并自动混入视频。
总体架构：
- 曲库 = 内置免版税曲库目录 + 用户上传/导入的本地音频（产品不内置、不自动下载受版权保护的歌曲）。
- Python 音频能力以独立 FastAPI 微服务提供（新建 services/audio-ai/），Node 服务端通过 HTTP 调用；
  该服务不可用时，主流程必须优雅降级（回退到现有选歌逻辑），不能报错崩溃。
- 运行时 LLM 提示词统一放在 docs/bgm-prompts.md，代码中以模板形式加载/复制，不要改写其语义。

工作规则：
1. 先阅读现有实现，再给出【改造方案 + 文件清单 + 数据结构/接口定义】，等我确认后再编码。
2. 在现有代码上增量改造，不要推倒重写；保持现有测试通过，新功能补充测试。
3. 只完成本阶段范围内的内容，不要提前实现后续阶段。
4. 模型权重（CLAP、MusicGen）和 API Key 通过环境变量/配置文件指定路径，不要在代码里联网下载或硬编码。
5. 完成后输出：改动摘要、如何运行、如何测试、已知限制。
```

---

## 阶段 1：曲库入库与自动打标签

```
【本阶段目标】建立可检索的 BGM 曲库。

1. 新建 services/audio-ai/（Python 3.10+, FastAPI），提供：
   - POST /analyze：输入音频文件路径，返回 bpm、key、energy(0-1)、mood 标签、genre 标签（Essentia，
     可用 librosa 兜底 BPM）、chorus_start/chorus_end（pychorus，失败时用能量最高片段代替）、duration。
   - POST /embed/audio：返回 CLAP 音频向量（LAION-AI/CLAP）。
   - POST /embed/text：返回 CLAP 文本向量。
   - 向量索引用 FAISS，持久化到 data/music_index/。
   - 提供 requirements.txt、README（安装、模型路径配置、启动命令）。
2. Node 服务端：
   - 曲库元数据表/文件（沿用项目现有的存储方式），字段至少包含：
     id, title, artist, file_path, source(builtin|user), duration, bpm, key, energy, mood[], genre[],
     chorus_start, chorus_end, hot_score(默认0, 可手动维护), trend_tags[], indexed_at。
   - 接口：上传/导入音频（支持批量导入一个本地目录）→ 调用 audio-ai 分析 + 向量化 → 入库。
   - 接口：曲库列表、编辑 hot_score/trend_tags、删除。
3. 内置曲库目录约定为 data/music_library/builtin/，提供一个扫描入库脚本。
4. 测试：mock audio-ai 服务，测试入库流程与降级行为。
```

---

## 阶段 2：视频理解 + 智能选歌

```
【本阶段目标】给每个视频片段推荐 BGM。

1. 片段特征：复用现有的 ASR 结果；镜头切点用 PySceneDetect（放在 audio-ai 服务中，新增 POST /scenes）；
   抽取 3-6 张关键帧。
2. 调用多模态 LLM（沿用项目现有的 LLM 调用封装），使用 docs/bgm-prompts.md 中的 PROMPT_MUSIC_BRIEF
   生成"音乐需求单"，做 JSON schema 校验 + 最多 2 次重试。
3. 检索：clap_query_en → /embed/text → FAISS Top20 → 加权粗排：
   score = 0.5*语义相似度 + 0.2*BPM匹配 + 0.15*能量匹配 + 0.15*归一化hot_score
   （vocal 为 none 时，对人声明显的曲目降权）。取 Top5。
4. 精选：使用 PROMPT_MUSIC_RERANK 让 LLM 输出 best + 2 个 alternatives + 截取参数 + 推荐理由。
5. 结果保存到项目/片段数据中，提供接口：获取推荐、手动切换为备选或任意曲库歌曲。
6. 若曲库为空或最高分低于阈值（可配置），标记 fallback_to_generate=true（生成逻辑在阶段 5 实现，本阶段只留接口）。
7. 测试：mock LLM 与 audio-ai，覆盖正常、JSON 异常重试、曲库为空、服务不可用降级。
```

---

## 阶段 3：自动混音与卡点

```
【本阶段目标】把选中的 BGM 高质量混入视频，在现有 music-render 逻辑上改造。

1. FFmpeg 混音：按 start_sec 截取、按片段时长裁切或循环、afade 淡入淡出、volume 音量。
2. 人声闪避：原视频有人声时，使用 sidechaincompress 让 BGM 在说话时自动压低；参数可配置。
3. 卡点：need_beat_sync=true 时，audio-ai 新增 POST /beats（librosa/madmom）返回节拍点；
   微调 start_sec，使 BGM 的强拍尽量对齐镜头切点（只调整音乐起点，不改动视频剪辑）。
4. 响度统一：最终输出做 loudnorm（目标约 -14 LUFS）。
5. 测试：扩展 music-render.test.ts，校验生成的 FFmpeg 参数，并用短样例音视频做一次真实渲染测试。
```

---

## 阶段 4：前端 ReviewMusic 改造

```
【本阶段目标】在现有 BGM 面板中接入"AI 按内容推荐"的结果。BGM 只是剪辑包装中的一环，属于最小化改动。

【硬性约束】
- 不改变现有页面布局、导航、交互流程和视觉风格；不新增页面或路由。
- 只修改 ReviewMusic.tsx / ReviewMusic.css 以及 api.ts 中与音乐相关的部分；ReviewPage.tsx 原则上不动，确需改动时先说明理由。
- 复用现有组件、样式变量、按钮和列表样式，不引入新的 UI 库。
- 阶段 1 已有的曲库上传、导入、筛选、热度编辑功能保持原样，不重做。

【需要做的（尽量小）】
1. 在现有 BGM 面板中，把"当前配乐"标记为 AI 推荐，显示一行推荐理由（可折叠或小字）。
2. 以现有列表样式显示 2 首备选，点击即替换，替换后走现有的重新渲染流程。
3. 在现有设置区内增加（如已有则复用）：音量、起点微调、"人声闪避"开关、"卡点"开关。不做波形编辑器。
4. 提供一个"重新推荐"按钮，放在现有操作区内。
5. 推荐失败或处于降级模式时，面板表现与改造前一致，只显示一行轻提示。

【交付前】列出所有改动的文件和改动点，并说明对其他页面没有影响。
```

---

## 阶段 5：MusicGen 兜底生成

```
【本阶段目标】没有合适曲目时自动生成 BGM。

1. audio-ai 新增 POST /generate：使用 audiocraft MusicGen（模型路径可配置，默认 musicgen-small，
   可切换 medium），提示词按 docs/bgm-prompts.md 中 PROMPT_MUSICGEN 拼接，时长 = 片段时长（超过 30 秒时分段生成再拼接，或生成循环段）。
2. 生成任务异步执行，返回任务 id，前端可轮询进度。
3. 生成结果自动入库（source=generated），走阶段 1 的分析流程，之后复用阶段 3 的混音。
4. 前端：在推荐区增加"AI 生成一首"按钮；fallback_to_generate=true 时自动提示。
5. 无 GPU 或模型未配置时，按钮置灰并给出说明，不影响其他功能。
```

---

## 发给 Codex 前的准备清单

- [ ] `git commit` 保存当前状态
- [ ] 安装 Python 3.10+ 和 FFmpeg
- [ ] 提前下载 CLAP 权重（如 `630k-audioset-best.pt` 或 HF 上的 `laion/clap-htsat-unfused`）、MusicGen 权重
- [ ] 准备一批免版税 BGM 放进 `data/music_library/builtin/`（Pixabay Music、FMA 等）
- [ ] 配置好 LLM API Key
