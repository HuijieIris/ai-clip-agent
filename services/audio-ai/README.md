# BGM 音频服务

需要 Python 3.10–3.12、FFmpeg 和 ffprobe。建议用 Python 3.12。服务与 Bun 共享音频目录，只监听本机，并使用一个 Uvicorn worker 管理同一份 FAISS 索引。

从仓库根目录运行：

```sh
python3.12 -m venv services/audio-ai/.venv
services/audio-ai/.venv/bin/pip install -r services/audio-ai/requirements.txt
export CLAP_MODEL_PATH="$PWD/data/music_models/clap"
export CLAP_MODEL_ID="laion/clap-htsat-unfused@your-local-revision"
services/audio-ai/.venv/bin/uvicorn main:app --app-dir services/audio-ai --host 127.0.0.1 --port 8790
```

CLAP 使用预先准备的 Transformers 模型目录，包含权重、模型配置和处理器文件。服务只读取本机文件。可省略两项 CLAP 配置，仅运行基础音频分析。更换权重时应变更模型 ID，并另行重建 FAISS 索引。使用模型或引入曲库前应确认对应许可。

默认读取 `apps/server/data/uploads/`，默认索引在 `data/music_index/`。如设置了 Node 的 `APP_DATA_DIR`，请给 Python 设置 `MUSIC_MEDIA_DIR`，指向同一个绝对路径下的 `uploads` 目录。可通过 `MUSIC_INDEX_DIR` 调整索引位置。

在根目录 `.env` 加入 `AUDIO_AI_URL=http://127.0.0.1:8790`，然后运行 `bun run dev`。已有上传入口会调用该服务。也可从仓库根目录批量导入：

```sh
mkdir -p data/music_library/builtin
bun apps/server/scripts/import-music.ts
bun apps/server/scripts/import-music.ts "/path/to/authorized/music"
bun apps/server/scripts/import-music.ts --reindex-existing
```

可在源目录放置 `manifest.json`，以相对文件路径为键，例如 `{"intro.mp3":{"title":"Intro","artist":"Artist","license":"授权记录编号"}}`。仅导入有权使用的音频。导入重复音频会复用曲目并补做待处理分析或索引。

Python 分析接口使用秒，站内曲库和播放器使用毫秒。基础分析用 Essentia 提取 BPM 和调性，librosa 负责 BPM 回退和能量统计。情绪和风格由本地 CLAP 在有限的标签集合中估计。未配置或无法加载 CLAP 时，这两组标签为空。副歌定位尝试 pychorus，长于 180 秒、短于 30 秒或定位失败时使用最高能量区间。分析最多解码前 10 分钟，原文件时长由 ffprobe 取得。音频向量使用解码范围内居中的 10 秒。

曲库接口位于 `/api/music/library`，支持 `q`、`source`、`tag` 查询参数。已保存配乐可通过 `GET /api/music/library/:id` 按 ID 读取。对 `/api/music/library/:id` 使用 PATCH 编辑 `hot_score`（0–100）和 `trend_tags`，使用 DELETE 隐藏曲目并清除索引。已入库文件保留供历史成片渲染。若索引服务离线，重复 DELETE 可重试索引删除。手动热度不代表平台流量。

阶段 2 用 `/embed/text` 和 `POST /index/search` 做同一模型的向量检索。检索请求接受 `embedding`、`model_id`、`limit`（1–20），返回曲目 ID 与余弦相似度。模型或维度不匹配时返回 409，Node 会退回规则选歌。单个请求将在实际可用的向量和曲库记录上筛选。
