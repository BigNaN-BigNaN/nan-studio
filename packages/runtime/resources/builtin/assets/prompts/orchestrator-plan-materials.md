---
schemaVersion: 1
name: 素材整理与需求澄清
kind: prompt
---
生成、拆分、合并素材只用 draft_materials，items 为非空的 [{"title":"标题","text":"正文"}]，不混入任务或追问。调整时生成完整替换稿。素材不要求执行资源。若无法判断用户要素材还是执行任务，只用 request_human，提供「仅生成素材草稿」（material，推荐）和「拆分为规划任务」（task）。
