<div align="center">

# Codex Voice Companion

### 让 Codex 的进度与完成消息，变成耳边即时响起的声音

[![Node.js 20+](https://img.shields.io/badge/Node.js-20%2B-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![Windows](https://img.shields.io/badge/Windows-10%20%2F%2011-0078D4?logo=windows11&logoColor=white)](https://www.microsoft.com/windows/)
[![Mosi TTS](https://img.shields.io/badge/TTS-Mosi-7C3AED)](https://platform.mosi.cn/docs/getting-started/overview)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

一个轻量、常驻本地的 Windows 语音桥接器。它监听 Codex 正在写入的可见消息，调用 Mosi TTS 合成语音，并在播报期间自动暂停音乐，结束后恢复播放。

</div>

> [!NOTE]
> 这是一个非官方社区项目。它不会修改 Codex，也不会读取或朗读内部推理、工具输出和用户输入。

## 为什么做这个项目

长时间和 AI 协作时，人不应该一直盯着窗口确认任务有没有进展。Codex Voice Companion 把重要消息主动念出来，让你可以继续写作、思考或听音乐：

- 可选择朗读阶段性进度、最终完成消息，或两者都读。
- 播报前暂停 Chrome、网易云音乐等 Windows 媒体会话，播完只恢复由本程序暂停的会话。
- 支持音色、音量增益和 `0.5×`～`2.0×` 本地播放速度。
- 登录 Windows 后自动启动，无需管理员权限。
- 消息严格排队，避免多条语音互相重叠。
- API Key、个人音色和试听音频默认不进入 Git。

```mermaid
flowchart LR
    A["Codex 可见消息"] --> B["本地只读监听"]
    B --> C["清理 Markdown 与敏感文本"]
    C --> D["Mosi TTS 合成"]
    D --> E["暂停其他媒体"]
    E --> F["Windows 播放语音"]
    F --> G["恢复原媒体"]
```

## 运行要求

- Windows 10 或 Windows 11
- Node.js 20 或更高版本
- Codex Desktop 或 Codex CLI，并存在 `%USERPROFILE%\.codex\sessions`
- 可用的 [Mosi Platform](https://platform.mosi.cn/) API Key 与 ready 状态音色

项目没有第三方 npm 依赖，克隆后即可运行。

## 快速开始

```powershell
git clone https://github.com/YunfanGoForIt/codex-tts.git
cd codex-tts

Copy-Item .env.example .env
Copy-Item tts.config.example.json tts.config.json
```

在 `.env` 中填入 Mosi API Key，并按需填入音色 ID：

```dotenv
MOSI_API_KEY=your_api_key
MOSI_VOICE_ID=your_voice_id
```

然后依次检查环境、试听和启动：

```powershell
npm run doctor
npm run speak -- "Codex 语音陪伴已连接"
npm start
```

`npm start` 会在当前窗口持续运行并显示结构化日志。若要隐藏窗口后台运行：

```powershell
npm run start:background
```

## 开机自动恢复

下面的命令会添加当前用户的注册表启动项，并立即启动服务：

```powershell
npm run install:autostart
```

它写入的位置是：

```text
HKCU\Software\Microsoft\Windows\CurrentVersion\Run\CodexMosiTTS
```

不需要管理员权限。停止服务或彻底移除自启动：

```powershell
npm run stop
npm run uninstall:autostart
```

## 选择播报范围

推荐默认只朗读最终完成消息，减少工作过程中的打断：

```json
{
  "speakCommentary": false,
  "speakFinalAnswer": true
}
```

若希望阶段性进度也播报，将 `speakCommentary` 改为 `true`。修改 `tts.config.json` 后重启后台服务生效：

```powershell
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

```powershell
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
- 非 `1.0×` 倍速会使用 Windows 原生媒体播放器；Python 播放器仅支持原速。
- 增益只影响 TTS 音频，不会修改系统或音乐应用的音量。

## 批量生成音色试听

真实 voice ID 属于个人配置，因此仓库只提供模板。先创建本地清单：

```powershell
Copy-Item voice-samples.config.example.json voice-samples.config.json
```

填入想对比的音色后运行：

```powershell
npm run samples
```

程序会为每个音色生成统一文案的 WAV、试听清单和播放列表，默认保存到 `voice-samples/`。该目录与本地清单均已被 `.gitignore` 排除。

也可以显式传入清单和输出目录：

```powershell
npm run samples -- .\my-voices.json .\voice-samples\my-comparison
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
| `TTS_PLAYER` | `powershell` | `auto` / `powershell` / `python` / `none` |
| `TTS_LOG_LEVEL` | `info` | `debug` / `info` / `warn` / `error` |

完整示例见 [`.env.example`](./.env.example) 和 [`tts.config.example.json`](./tts.config.example.json)。

## 隐私与安全

- API Key 只从环境变量或本地 `.env` 读取，日志不会记录 Key。
- 发送前会移除代码块、URL、Markdown 噪音和记忆引用，并遮蔽常见密钥、Bearer Token 与密码字段。
- 日志只记录消息类型、字数、耗时和错误代码，不记录消息原文或会话 ID。
- Codex 会话文件始终留在本机，本项目以只读方式监听它们。
- 为完成语音合成，经过清理的可见消息文本会发送到 Mosi API。
- 临时 WAV 位于 `%TEMP%\codex-mosi-tts`，播放后删除；崩溃遗留文件会在下次启动时清理。
- `.env`、`tts.config.json`、`.runtime/`、`voice-samples/` 和常见音频文件默认不会提交到 Git。

## 兼容性说明

Codex 尚未将本地 session JSONL 定义为稳定公开接口。本项目兼容当前常见的 `event_msg` 与备用 `response_item` 事件形状，并会跨形状去重；未来 Codex 更新后若不再播报，可能需要同步调整监听器。

媒体暂停依赖 Windows Global System Media Transport Controls。能出现在 Windows 媒体控制面板中的浏览器和音乐应用通常可以被暂停；未注册为系统媒体会话的声音源不会受影响。程序只恢复自己实际暂停的会话，不会误启动原本处于暂停状态的音乐。

## 故障排查

先运行：

```powershell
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
- 能合成但没有声音：检查 Windows 默认输出设备，并运行 `npm run speak` 单独测试播放。
- 音乐没有自动暂停：确认对应应用能出现在 Windows 系统媒体控制面板中。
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
