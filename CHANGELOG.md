# Changelog

本项目遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)。

## [0.1.0] - 2026-12-30

### Added

- 首次公开开源发布。
- 为 `openai-completions` 路由上缺少档位的新对话模型自动补齐 `reasoningEfforts`。
- 按「同 provider 同族 → 同 provider 最常见映射 → 标准五档」顺序继承，并尊重 provider 默认 `reasoning` 档。
- 只通过公开 `settings` 服务做最小写入；已有档位（包括 `false`）不改，用户删掉的档位不补回。
- 自带 `node:test` 纯逻辑测试，不依赖宿主。
