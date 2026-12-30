# dsh-effort-autofill

给 DeepSeek Harness 的 `llm-pi-ai` 路由里**新加入的对话模型自动补齐推理强度档位（`reasoningEfforts`）**。

不少中转站或自建网关的 `/v1/models` 只返回 `id` 和 `name`，不告诉客户端该模型支持哪些思考档位。模型被同步进 DSH 后，选择器里没有推理强度选项；如果路由又设了默认 `reasoning`，选中发送时会直接报 `UNSUPPORTED_REASONING_EFFORT`。本插件会在本地按同族模型自动补全档位映射。

- DSH：`^0.4.0-rc.2`
- Node.js：`>= 20`
- 许可证：MIT

## 行为

- **触发时机**：插件启动后 0.8 秒扫一次；之后每 `pollMs`（默认 1500 毫秒）轮询一次；设置页发出 `settings/document-updated` 时也扫一次。
- **处理范围**：只处理 `api: 'openai-completions'` 的路由上的对话模型；图像、视频、语音、嵌入等模型自动跳过，不会给它们造出假档位。
- **只补不改**：
  - 首次扫描为当前缺 `reasoningEfforts` 的模型补档位；之后只处理新出现的模型 id。
  - 已经有 `reasoningEfforts` 的模型一律不动，包括显式设为 `false` 的。
  - 你事后主动删掉某老模型的档位，不会自动补回来（该 id 已记入 `known`）。
- **继承顺序**：
  1. 同 provider、同族的现有档位映射。同族指去掉 `auto/` 前缀和日期快照后缀（如 `-1214`、`-1017`、`-260628`）后同名。
  2. 同 provider 所有现有映射里出现次数最多的那套档位。
  3. 标准五档：`off: none`、`low`、`medium`、`high`、`max`。
- **尊重路由默认档**：provider 级配置了 `reasoning` 默认档（例如 `max`）时，优先选含该档的模板；继承来的映射缺这一档时补一行同名直传值。
- **最小写入**：只调用 DSH 公开的 `settings` 服务——`describe()` 读取 `llm-pi-ai`，确有变化时才 `update('llm-pi-ai', { providers: { <改动 provider>: { models } } })`，并且只提交被改动的 provider。
- **本地状态**：`~/.dsh/data/dsh-effort-autofill/state.json`（可用环境变量 `DSH_EFFORT_AUTOFILL_STATE` 覆盖），记录每个 provider 见过的模型 id 与最近一次扫描摘要。插件不联网。

## 配置

包内 `cordis.patch.yml` 的默认配置：

```yaml
- insert:
    - id: dsh-effort-autofill
      name: 'dsh-effort-autofill'
      config:
        enabled: true
        pollMs: 1500
        apis:
          - openai-completions
```

## 安装

```powershell
git clone https://github.com/maozhuoshushu/dsh-effort-autofill.git
```

然后在 DSH 的插件页通过「插件 → 添加插件」选择克隆下来的目录（由代理安装时对应 `plugin_manager` 的 `install_bundle`，`target` 指向该目录的绝对路径）。安装后重启或重载生效。

`package.json` 已声明 `dsh.bundle.patch`，无需额外构建；Host 侧是零依赖纯 ESM。

## 测试

```powershell
npm test
# 等价于 node --test lib/core.test.mjs
```

测试只跑纯逻辑（`lib/core.mjs`），不调用宿主、不修改真实设置。

## 许可证

[MIT](LICENSE)
