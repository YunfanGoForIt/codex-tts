<div align="center">

# Codex Voice Companion

### 让 Codex 的进度与完成消息，变成耳边即时响起的声音

[![Node.js 20+](https://img.shields.io/badge/Node.js-20%2B-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![Windows](https://img.shields.io/badge/Windows-10%20%2F%2011-0078D4?logo=windows11&logoColor=white)](https://www.microsoft.com/windows/)
[![macOS](https://img.shields.io/badge/macOS-12%2B-000000?logo=apple&logoColor=white)](https://www.apple.com/macos/)
[![Mosi TTS](https://img.shields.io/badge/TTS-Mosi-7C3AED)](https://platform.mosi.cn/docs/getting-started/overview)
[![CI](https://github.com/YunfanGoForIt/codex-tts/actions/workflows/ci.yml/badge.svg)](https://github.com/YunfanGoForIt/codex-tts/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

一个轻量、常驻本地的 Windows 与 macOS 语音桥接器。它监听 Codex 正在写入的可见消息，调用 Mosi TTS 合成语音，并在播报期间暂停支持的音乐应用，结束后恢复播放。

</div>

> [!NOTE]
> 这是一个非官方社区项目。它不会修改 Codex，也不会读取或朗读内部推理、工具输出和用户输入。

## 为什么做这个项目

长时间和 AI 协作时，人不应该一直盯着窗口确认任务有没有进展。Codex Voice Companion 把重要消息主动念出来，让你可以继续写作、思考或听音乐：

- 可选择朗读阶段性进度、最终完成消息，或两者都读。
- Windows 可暂停系统媒体会话；macOS 可暂停 Apple Music、Spotify 等支持脚本控制的应用。
- 支持音色、音量增益和 `0.5×`～`2.0×` 本地播放速度。
- 登录 Windows 或 macOS 后自动启动，无需管理员权限。
- 消息严格排队，避免多条语音互相重叠。
- API Key、个人音色和试听音频默认不进入 Git。

```mermaid
flowchart LR
    A["Codex 可见消息"] --> B["本地只读监听"]
    B --> C["清理 Markdown 与敏感文本"]
    C --> D["Mosi TTS 合成"]
    D --> E["暂停其他媒体"]
    E --> F["系统原生播放器播报"]
    F --> G["恢复原媒体"]
```

## 运行要求

- Windows 10/11，或 macOS 12 及以上版本（Intel / Apple Silicon）
- Node.js 20 或更高版本
- Codex Desktop 或 Codex CLI，并存在 Codex session 目录
- 可用的 [Mosi Platform](https://platform.mosi.cn/) API Key 与 ready 状态音色

项目没有第三方 npm 依赖，克隆后即可运行。

## 快速开始

Windows PowerShell：

```powershell
git clone https://github.com/YunfanGoForIt/codex-tts.git
cd codex-tts

Copy-Item .env.example .env
Copy-Item tts.config.example.json tts.config.json
```

macOS Terminal：

```bash
git clone https://github.com/YunfanGoForIt/codex-tts.git
cd codex-tts

cp .env.example .env
cp tts.config.example.json tts.config.json
```

在 macOS 上，建议克隆到 `~/Developer` 等普通目录，避免将长期运行的 LaunchAgent 放在受额外隐私保护的 Desktop、Documents 或 iCloud Drive 目录中。

在 `.env` 中填入 Mosi API Key，并按需填入音色 ID：

```dotenv
MOSI_API_KEY=your_api_key
MOSI_VOICE_ID=your_voice_id
```

然后依次检查环境、试听和启动：

```bash
npm run doctor
npm run speak -- "Codex 语音陪伴已连接"
npm start
```

`npm start` 会在当前窗口持续运行并显示结构化日志。若要隐藏窗口后台运行：

```bash
npm run start:background
```

## 开机自动恢复

下面的命令会安装当前用户级自启动项，并立即启动服务：

```bash
npm run install:autostart
```

不同系统写入的位置：

| 系统 | 自启动机制 | 位置 |
| --- | --- | --- |
| Windows | 当前用户注册表 Run 项 | `HKCU\Software\Microsoft\Windows\CurrentVersion\Run\CodexMosiTTS` |
| macOS | 当前用户 LaunchAgent | `~/Library/LaunchAgents/io.github.yunfangoforit.codex-tts.plist` |

不需要管理员权限。停止服务或彻底移除自启动：

```bash
npm run stop
npm run uninstall:autostart
```

macOS 13 及以上版本可能会在“系统设置 → 通用 → 登录项”中显示该后台项目。`npm run stop` 只停止本次运行，保留自启动配置；下次登录仍会恢复。`npm run uninstall:autostart` 才会删除配置。

## 选择播报范围

推荐默认只朗读最终完成消息，减少工作过程中的打断：

```json
{
  "speakCommentary": false,
  "speakFinalAnswer": true
}
```

若希望阶段性进度也播报，将 `speakCommentary` 改为 `true`。修改 `tts.config.json` 后重启后台服务生效：

```bash
npm run stop
npm run start:background
```

也可以在 `.env` 中设置。`TTS_PHASES` 的优先级最高：

```dotenv
# 只读最终消息
TTS_PHASES=final_answer

# 或同时读取进度与最终消息
# TTS_PHASES=commentary,final_answer
```

## 音色、语速与音量

列出账户可用音色：

```bash
npm run voices
```

将选中的 ID 写入 `.env` 的 `MOSI_VOICE_ID`，或写入本地 `tts.config.json`。环境变量优先于本地 JSON 配置。

```json
{
  "voiceId": "your_voice_id",
  "voiceName": "可选的备注名称",
  "playbackGainDb": 4,
  "playbackRate": 1.2,
  "speakCommentary": false,
  "speakFinalAnswer": true
}
```

- `playbackRate`：本地播放倍速，范围 `0.5`～`2.0`，无需 TTS 服务端支持。
- `playbackGainDb`：数字增益，范围 `-12`～`+12 dB`，带峰值保护。
- Windows 自动选择 PowerShell 原生播放器；macOS 使用系统自带的 `afplay`。两端均支持倍速。
- 增益只影响 TTS 音频，不会修改系统或音乐应用的音量。

## 批量生成音色试听

真实 voice ID 属于个人配置，因此仓库只提供模板。先创建本地清单：

Windows：

```powershell
Copy-Item voice-samples.config.example.json voice-samples.config.json
```

macOS：

```bash
cp voice-samples.config.example.json voice-samples.config.json
```

填入想对比的音色后运行：

```bash
npm run samples
```

程序会为每个音色生成统一文案的 WAV、试听清单和播放列表，默认保存到 `voice-samples/`。该目录与本地清单均已被 `.gitignore` 排除。

也可以显式传入清单和输出目录：

```bash
npm run samples -- ./my-voices.json ./voice-samples/my-comparison
```

## 配置参考

配置优先级为：进程环境变量 → `.env` → `tts.config.json` → 内置默认值。

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `MOSI_API_KEY` | 无 | Mosi API Key；也兼容 `MOSI-API-KEY` |
| `MOSI_VOICE_ID` | 自动选择 | 指定音色 ID |
| `MOSI_VOICE_NAME` | 无 | 按名称匹配音色 |
| `MOSI_MODEL` | `moss-tts` | 合成模型 |
| `TTS_SPEAK_COMMENTARY` | `true` | 是否朗读阶段性消息 |
| `TTS_SPEAK_FINAL_ANSWER` | `true` | 是否朗读最终完成消息 |
| `TTS_PHASES` | 未设置 | 直接指定 `commentary`、`final_answer` 或两者 |
| `TTS_THREAD_SOURCES` | `user,automation` | 监听普通任务和 Codex 自动化任务 |
| `TTS_MAX_CHARS_PER_REQUEST` | `500` | 长消息分段长度 |
| `TTS_PAUSE_OTHER_MEDIA` | `true` | 播报时暂停其他媒体 |
| `TTS_MEDIA_PAUSE_MAX_MS` | `900000` | 异常情况下恢复媒体的保护时间 |
| `TTS_PLAYBACK_GAIN_DB` | `4` | TTS 音频增益，范围 `-12`～`+12` |
| `TTS_PLAYBACK_RATE` | `1.0` | 本地播放速度，范围 `0.5`～`2.0` |
| `TTS_PLAYER` | `auto` | `auto` / `powershell` / `python` / `afplay` / `none` |
| `TTS_MACOS_MEDIA_APPS` | Music、Spotify | macOS 上尝试暂停的可脚本控制应用标识，以逗号分隔 |
| `TTS_LOG_LEVEL` | `info` | `debug` / `info` / `warn` / `error` |

完整示例见 [`.env.example`](./.env.example) 和 [`tts.config.example.json`](./tts.config.example.json)。

## 隐私与安全

- API Key 只从环境变量或本地 `.env` 读取，日志不会记录 Key。
- 发送前会移除代码块、URL、Markdown 噪音和记忆引用，并遮蔽常见密钥、Bearer Token 与密码字段。
- 日志只记录消息类型、字数、耗时和错误代码，不记录消息原文或会话 ID。
- Codex 会话文件始终留在本机，本项目以只读方式监听它们。
- 为完成语音合成，经过清理的可见消息文本会发送到 Mosi API。
- 临时 WAV 位于系统临时目录下的 `codex-mosi-tts`，播放后删除；崩溃遗留文件会在下次启动时清理。
- `.env`、`tts.config.json`、`.runtime/`、`voice-samples/` 和常见音频文件默认不会提交到 Git。

## 兼容性说明

Codex 尚未将本地 session JSONL 定义为稳定公开接口。本项目兼容当前常见的 `event_msg` 与备用 `response_item` 事件形状，并会跨形状去重；未来 Codex 更新后若不再播报，可能需要同步调整监听器。

| 能力 | Windows | macOS |
| --- | --- | --- |
| 播放 | PowerShell 原生媒体接口；原速时可选 Python `winsound` | 系统 `/usr/bin/afplay` |
| 倍速 | `0.5×`～`2.0×` | `0.5×`～`2.0×` |
| 暂停其他媒体 | Windows Global System Media Transport Controls，可覆盖多数浏览器和音乐应用 | Automation，默认支持 Apple Music 与 Spotify |
| 登录自启动 | HKCU Run | `launchd` LaunchAgent |

两端都只恢复本程序确实暂停的来源。macOS 第一次控制 Music 或 Spotify 时会显示 Automation 授权提示；请点击“允许”，之后可在“系统设置 → 隐私与安全性 → 自动化”中调整。

macOS 没有供普通命令行程序使用的稳定公开全局媒体会话控制接口，因此当前版本不会盲目发送播放/暂停媒体键。Chrome、Safari 中的网易云音乐等网页声音可以正常与 TTS 同时播放，但暂时不会自动暂停。`TTS_MACOS_MEDIA_APPS` 可以加入其他实现 `player state`、`pause`、`play` AppleScript 接口的应用标识。

> [!IMPORTANT]
> Windows 路径已做真实端到端运行验证；macOS 路径已通过自动化的平台模拟、播放命令、配置和 LaunchAgent 生成测试，但本仓库的当前开发环境不是 Mac。首次在 MacBook 安装后请先运行 `npm run doctor` 与 `npm run speak` 完成设备侧验收。

## 故障排查

先运行：

```bash
npm run doctor
npm run check
```

后台日志位于：

```text
.runtime/bridge.log
.runtime/bridge-error.log
```

常见情况：

- `Mosi API key is missing`：确认已将 `.env.example` 复制为 `.env` 并填入 Key。
- 找不到 ready 音色：访问 [Mossland 音色库](https://studio.mosi.cn/voice/library)，再设置 `MOSI_VOICE_ID`。
- 能合成但没有声音：检查系统默认输出设备，并运行 `npm run speak` 单独测试播放。
- Windows 音乐没有暂停：确认应用能出现在系统媒体控制面板中。
- macOS Music/Spotify 没有暂停：在“系统设置 → 隐私与安全性 → 自动化”中允许 Terminal 或 Node 控制对应应用。
- macOS 自启动报错：确认项目不在受保护或同步中的目录，并重新执行 `npm run install:autostart`。
- macOS 更新或重新安装 Node.js 后自启动失效：LaunchAgent 保存了 Node 的绝对路径，请重新执行 `npm run install:autostart`。
- 重启后没有自动运行：重新执行 `npm run install:autostart`，并查看 `.runtime/bridge-error.log`。

## 项目结构

```text
codex-tts/
├─ src/                     # 监听、文本清理、Mosi 客户端与播放队列
├─ scripts/                 # 后台运行、自启动、媒体控制与音色试听
├─ test/                    # Node.js 单元测试
├─ .env.example             # 环境变量模板
├─ tts.config.example.json  # 本地偏好模板
└─ README.md
```

## Mosi 参考

- [平台概览](https://platform.mosi.cn/docs/getting-started/overview)
- [快速开始](https://platform.mosi.cn/docs/guides/quickstart)
- [语音合成接口](https://platform.mosi.cn/docs/reference/speech)
- [音色列表](https://platform.mosi.cn/docs/reference/voices-list)
- [错误与限制](https://platform.mosi.cn/docs/errors-and-limits/limits)

## License

[MIT](./LICENSE) © 2026 YunfanGoForIt
