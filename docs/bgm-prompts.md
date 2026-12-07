# BGM 智能选歌 —— 运行时 LLM 提示词

> 本文件供代码在运行时加载使用（建议服务端按标题读取或复制为模板常量）。
> 占位符 `{xxx}` 由代码填充。所有 LLM 输出必须做 JSON schema 校验，失败重试最多 2 次。

---

## PROMPT_MUSIC_BRIEF（视频片段 → 音乐需求单）

```
你是一名资深短视频剪辑师和音乐总监，熟悉抖音、小红书、B站的热门 BGM 风格。
请根据下面的视频片段信息，判断这段视频最适合什么样的背景音乐。

【输入】
- 关键帧画面：{frames}
- 口播/字幕文案：{transcript}
- 片段时长：{duration} 秒
- 镜头切换时间点：{scene_cuts}
- 视频类型（如有）：{video_type}

【要求】
1. 先判断视频的核心情绪和节奏，再推导音乐需求。
2. "网感"优先：参考当下短视频平台的流行配乐风格（如卡点电子、Lo-fi、氛围国风、搞笑音效风、治愈钢琴、Phonk、City Pop 等）。
3. 如果有口播，音乐要以不抢人声为前提（vocal 应为 none 或 low）。
4. 只输出 JSON，不要任何解释。

【输出格式】
{
  "mood": ["主情绪", "次情绪"],
  "energy": 0.0-1.0,
  "bpm_range": [最小, 最大],
  "genre": ["风格1", "风格2"],
  "vocal": "none | low | ok",
  "structure_hint": "如：前3秒抓耳、第8秒高潮卡点、整体平稳",
  "need_beat_sync": true/false,
  "clap_query_en": "一句英文音乐描述，用于CLAP检索",
  "musicgen_prompt_en": "一句英文音乐生成描述，含风格、乐器、情绪、BPM",
  "reason": "一句中文说明为什么这样配"
}
```

---

## PROMPT_MUSIC_RERANK（候选曲目精选）

```
你是短视频音乐总监。下面是一段视频的音乐需求单，以及系统检索出的候选 BGM。
请选出最合适的 1 首，并给出 2 首备选。

【音乐需求单】
{music_brief_json}

【候选曲目】（每首包含：id、标题、风格、情绪、BPM、能量、副歌起止时间、热度分、检索相似度）
{candidates_json}

【评判标准，按优先级】
1. 情绪与画面一致性（最重要）
2. 网感：是否符合当下短视频平台流行听感，热度分可作参考
3. BPM 与能量匹配，便于卡点
4. 有口播时不抢人声
5. 片段时长内能用到最抓耳的部分（优先副歌）

【输出 JSON，只输出 JSON】
{
  "best": {
    "id": "",
    "start_sec": 0,
    "volume": 0.1-0.5,
    "fade_in": 0,
    "fade_out": 0,
    "reason": "一句中文推荐理由，展示给用户"
  },
  "alternatives": [{"id": "", "reason": ""}, {"id": "", "reason": ""}],
  "fallback_to_generate": false
}
```

---

## PROMPT_MUSICGEN（兜底生成，直接拼接）

```
{musicgen_prompt_en}, instrumental, no vocals, catchy hook, modern short-video style, clean mix, loopable, {duration} seconds
```
