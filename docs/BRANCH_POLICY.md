# 分支策略与收尾记录

- 默认分支：`main`。
- MCP 采用单主分支开发；日常开发、修复和 CI 均直接面向 `main`。
- 2026-12-21 已将原 `feature/mcp-completion` 的 16 个提交 fast-forward 到 `main`，没有 force push，也没有覆盖 `main` 原有提交。
- GitHub Actions CI 已改为仅对 `main` 的 push 和 Pull Request 运行，覆盖 Ubuntu/Windows 与 Node.js 24，执行依赖安装、TypeScript 检查、构建和单元测试。
- 当前仓库尚未提交 `package-lock.json`。CI 仍会先生成锁文件再执行 `npm ci`，因此 CI 可验证，但传递依赖尚未通过仓库锁文件固定。应在可联网的 Node.js 24 环境生成并提交锁文件。
- 原功能分支 `feature/mcp-completion` 尚未删除；当前 GitHub 工具连接没有删除分支能力。删除它不会影响 `main`，可在 GitHub Branches 页面手动删除。
- 真实 Master OpenAPI 联调、管理员账号端到端调用、Linux/Windows 实机部署与系统密钥库验证仍属于后续实测，不在本次代码分支收尾范围内。
