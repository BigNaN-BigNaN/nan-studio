# .ns 工作区配置目录（NaN-Studio）

本目录存放当前工作区层的智能体与资产配置：

- `agents/`：工作区覆写的智能体定义（Markdown + YAML frontmatter）
- `assets/prompts/`：工作区提示词资产
- `assets/rules/`：工作区规则资产（执行时同步给外部 CLI）
- `assets/skills/`：工作区技能资产
- `assets/mcp/`：工作区 MCP 清单（JSON，注意不要提交含明文密钥的环境变量）
- `flows/`：工作区流程定义（JSON / .canvas.json）

## Git 提交建议

- **建议纳入版本控制**：`README.md`、`agents/`、`assets/prompts/`、`assets/rules/`、`assets/skills/`、`flows/`
- **建议写入 `.gitignore`**：
  - `.ns/synced-assets/`（运行时自动同步的临时产物）
  - `.ns/attachments/`（对话图片临时落盘目录）
  - `.ns/assets/mcp/*.local.json` 或包含个人 API Key / 令牌的本机覆盖文件
