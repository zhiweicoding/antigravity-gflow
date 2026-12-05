# Google Flow Studio (`antigravity-gflow`)

> 跨平台 **Antigravity 插件 + 可视化创作工作台（MCP App）+ Chrome 后台静默扩展（MV3）**，直接驱动你本机已登录的真实 Chrome 在后台标签页操作 [Google Flow](https://flow.google.com/)（Veo / Omni 1.2 / Nano Banana），支持 **macOS / Windows / Linux**，**零 Docker、零弹窗抢焦点、自带积分上限护栏**。

![Google Flow Studio 预览（浅色模式）](assets/preview-light.png)

<details>
<summary>查看深色模式界面预览</summary>

![Google Flow Studio 预览（深色模式）](assets/preview-dark.png)

</details>

---

## 🤖 一句话交给 AI 全自动安装（推荐）

把下面这句话**直接复制发送给 Antigravity**（或 Claude Code / Codex 等带终端能力的 AI 助手），它会自动帮你克隆仓库、安装依赖、配置 Antigravity 插件，并自动弹出 Chrome 扩展目录与 `chrome://extensions` 引导你完成 Chrome 扩展安装与配对：

```text
请帮我安装 Google Flow Studio（https://github.com/zhiweicoding/antigravity-gflow）：
1. 把仓库克隆到 ~/.gemini/config/plugins/gflow（Windows 克隆到 %USERPROFILE%\.gemini\config\plugins\gflow）；
2. 运行该目录下的 scripts/install.py 完成 Python/uv 依赖安装，并自动打开 extension 扩展目录和 Chrome 的 chrome://extensions 页面；
3. 告诉我重启/刷新 Antigravity 后，如何在 Chrome 加载已解压的 extension 目录并粘贴面板里的配对密钥完成连接。
```

<details>
<summary>English One-Line AI Install Prompt</summary>

```text
Please install Google Flow Studio from https://github.com/zhiweicoding/antigravity-gflow: clone it to ~/.gemini/config/plugins/gflow (or %USERPROFILE%\.gemini\config\plugins\gflow on Windows), run scripts/install.py to sync uv dependencies and open both the unpacked extension/ folder and Chrome's chrome://extensions page, then guide me through loading the unpacked Chrome extension and pasting the Bridge Token from the Google Flow Studio panel.
```

</details>

---

## ✨ 核心特性

- **真实 Chrome 后台静默运行，绝不抢焦点**：通过 Chrome MV3 扩展在后台标签页（`active: false`）执行正常页面交互，无需 Docker、不启动额外浏览器进程、不打断你当前的键盘输入与窗口切换。
- **全平台开箱即用（macOS / Windows / Linux）**：纯 Python（`uv` 管理）+ 零构建 MV3 Chrome 扩展，通过本机回环认证 WebSocket（`ws://127.0.0.1:19420/ws`）通信，无需写 Windows 注册表或配置 Native Messaging Host。
- **现代化双栏创作工作台**：
  - 支持**拖拽上传 / 点击选图 / `⌘V` 粘贴图片**作为参考图（R2V / I2I）或首尾帧（I2V），告别手打本地路径；
  - 可视化画幅比例切换（`9:16` / `16:9` / `1:1` / `4:3` / `3:4`）、时长与数量快选、`⌘+Enter` 快捷生成；
  - 右侧实时 4 阶段进度条（派发任务 → 配置参数 → Flow 渲染 → 自动保存）、成品缩略图预览与一键打开输出目录；
  - 自动跟随 Antigravity 浅色 / 深色主题。
- **提交前积分上限护栏**：默认开启 `max_credits` 护栏，在 Flow 提交渲染前自动读取页面预估报价，超限时自动中止且不扣费。
- **可选双引擎（集成 `gflow-cli`）**：若本机已安装 `gflow-cli`，自动解锁离线 SQLite 素材库检索、视频编辑（Edit）、视频续写（Extend）、视频/图片超分（Upscale）以及 0 积分补下载。

---

## 📦 手动安装指南（macOS / Windows / Linux）

### 前置依赖

- **Google Chrome**（保持正常登录 `https://flow.google.com/`）
- **[uv](https://docs.astral.sh/uv/)**（用于隔离运行 Python MCP Server，无需手工配置 venv）

### 第一步：安装 Antigravity 插件

**macOS / Linux：**
```bash
git clone https://github.com/zhiweicoding/antigravity-gflow.git ~/.gemini/config/plugins/gflow
python3 ~/.gemini/config/plugins/gflow/scripts/install.py
```

**Windows（PowerShell）：**
```powershell
git clone https://github.com/zhiweicoding/antigravity-gflow.git "$HOME\.gemini\config\plugins\gflow"
python "$HOME\.gemini\config\plugins\gflow\scripts\install.py"
```

> `scripts/install.py` 会自动完成 `uv sync`，复制 `extension/` 目录路径到剪贴板，并在 Finder / 资源管理器中打开该目录、拉起 Chrome 的 `chrome://extensions` 页面。

### 第二步：安装 Chrome 后台扩展（30 秒，零构建）

> 说明：Chrome 出于安全策略不允许脚本静默强装商店外未签名扩展，通过「开发者模式加载已解压目录」是最稳定、跨 macOS / Windows 均永久有效的官方方式。

1. 在 Chrome 地址栏打开 `chrome://extensions`（安装脚本会自动帮你打开）。
2. 开启右上角 **开发者模式（Developer mode）**。
3. 点击左上角 **加载已解压的扩展程序（Load unpacked）**，选择本插件目录下的 **`extension/`** 文件夹（可在 Antigravity 面板里直接点「打开文件夹」定位）。
4. 重启或刷新 Antigravity，在左侧栏打开 **Google Flow Studio** 面板：
   - 点击 **一键复制配对密钥**；
   - 点击 Chrome 右上角 **Google Flow Studio** 扩展图标，粘贴密钥并点 **保存并连接 Antigravity**；
   - 若尚未登录 Google Flow，点一次 **去 Chrome / 前台登录** 登录你的 Google 账号即可。之后所有生图 / 生视频都会在后台标签页静默完成，成品自动下载到本地输出目录。

---

## 🎯 支持的模型与模式

| 类别 | 模型标识 | 说明 | 参考图上限 | 时长 / 能力 |
| :--- | :--- | :--- | :---: | :--- |
| **视频生成** | `omni-1.2-flash` | Omni 1.2 Flash（默认，快速） | 7 张 | 3–15s · 360p / 720p |
| **视频生成** | `omni-1.2` | Omni 1.2（高质量） | 7 张 | 3–15s · 360p / 720p |
| **视频生成** | `veo-lite` / `veo-lite-lp` | Veo 3.1 Lite | 3 张 | 4 / 6 / 8s |
| **视频生成** | `veo-quality` | Veo 3.1 Quality（电影级） | 0（纯文生/首尾帧） | 4 / 6 / 8s |
| **图片生成** | `nano2.1` | Nano Banana 2.1（默认） | 10 张 | 多画幅 T2I / I2I |
| **图片生成** | `nano-pro` | Nano Pro（精绘） | 10 张 | 多画幅 T2I / I2I |
| **图片生成** | `nano2-lite` | Nano 2 Lite（极速） | 3 张 | 多画幅 T2I / I2I |
| **后期工具** | `video_edit` / `video_extend` / `upscale` | 视频编辑、续写、2K/4K 超分 | 依赖本机 `gflow-cli` | 自动路由 CLI 引擎 |

---

## 🏗️ 架构与安全设计

```mermaid
flowchart LR
    A["Antigravity Agent / Studio MCP App UI"] <-->|"MCP stdio"| B["server/server.py (Python + Starlette)"]
    B <-->|"127.0.0.1 认证 WebSocket & HTTP (Port 19420)"| C["Chrome MV3 Extension (background.js)"]
    C <-->|"chrome.tabs (active: false 静默后台)"| D["flow.google.com 后台标签页 (content.js)"]
    B -.->|"可选双引擎"| E["本机 gflow-cli"]
```

- **严格本地回环通信**：桥接服务仅监听 `127.0.0.1`（不暴露局域网/公网），校验恒定时间对比的 32 位随机 `bridge_token` 以及严格的 `chrome-extension://` Origin 校验。
- **不代理、不窃取 Cookie**：扩展仅操作你在本机 Chrome 已登录的真实 `flow.google.com` 标签页，不导出账号凭证到任何第三方服务器。
- **内置 Agent 安全规则**：插件附带 `rules/AGENTS.md`，防止 AI 绕过积分护栏、泄露本地配对密钥或未经允许把 Chrome 切到前台。

---

## 🛠️ 本地开发与测试

```bash
# 重新构建单文件 MCP App 前端包（ui/dist/studio.html 已预编译提交，普通用户安装无需 Node.js）
cd ui && npm install && npm run build

# 运行后端、桥接协议与文件上传单元测试
cd server && uv sync --extra dev && uv run pytest -v
```

---

## ❓ 常见问题

1. **打开面板后仍显示「等待连接」？**
   - 确认已在 Chrome 扩展弹窗粘贴配对密钥并点「保存并连接」；若刚安装/更新插件，请在 Antigravity 中重启或重载 MCP 插件让本地 `19420` 端口启动。
2. **后台生成时提示 Flow 页面未就绪？**
   - 点击面板或扩展弹窗里的 **前台登录**，确认 Chrome 中 `https://flow.google.com/` 已登录且通过了 Google 账号验证，之后即可切回其他应用后台静默使用。
3. **如何修改默认成品保存目录或积分上限？**
   - 在顶部导航切换到 **设置**，修改「成品默认保存目录」与「默认积分上限护栏」并保存即可（默认保存在 `~/Downloads/gflow-studio`）。

---

## License

MIT
