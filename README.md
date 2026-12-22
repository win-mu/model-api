# model-api · 通用大模型 API 接口调用层

从「自定义大模型口语记忆伴侣」项目中抽离出来的**纯接口调用模块**：一行代码接入任意 **OpenAI 兼容**大模型服务，覆盖 Chat / ASR（语音识别）/ TTS（语音合成），自带服务商预设与错误翻译，零依赖、零构建、浏览器与 Node 通用。

## 包含文件

```text
model-api/
├── api.js          # 接口层主体（IIFE，挂载到 window.TutorApi）
├── test/
│   └── test-api.js # 逻辑回归测试（node test/test-api.js，39 项断言）
└── README.md
```

## 特性

1. **服务商预设**（`PROVIDERS`，共 10 项）：DeepSeek / **Anthropic Claude（Messages 协议）** / Kimi 月之暗面 / 阿里通义千问 / 智谱 GLM / OpenAI / OpenRouter / 硅基流动 / Ollama 本地 / 自定义，含默认 Base URL 与模型名。
2. **双协议支持**：
   - **OpenAI 协议**（`/chat/completions`，`Authorization: Bearer`）：覆盖上表除 Anthropic 外的所有服务商。
   - **Anthropic Messages 协议**（`POST /v1/messages`，`x-api-key` + `anthropic-version` 头，`system` 顶层字段，`content[]` 数组返回）：选择 Anthropic 预设或 Base URL 含 `anthropic` 时自动切换，含浏览器 CORS 所需的 `anthropic-dangerous-direct-browser-access` 头；`response_format`（json_object）对 Claude 自动跳过。Claude Code 的底层就是这套协议，任何 Anthropic 协议的中转站把 Base URL 填进去即可。
3. **智能 Base URL 解析**（`resolveBase` / `normalizeBaseUrl`）：
   - 裸域名自动补 `/v1`：`https://api.deepseek.com` → `https://api.deepseek.com/v1/chat/completions`
   - 已带路径原样保留：`https://open.bigmodel.cn/api/paas/v4`、`https://dashscope.aliyuncs.com/compatible-mode/v1`
   - 用户无需理解 `/v1`，填什么都能拼对。
4. **ASR / TTS 双风格自动降级**：
   - DeepSeek 风格：`POST /v1/tools/asr`、`POST /v1/tools/tts`
   - OpenAI 兼容风格：`POST /audio/transcriptions`、`POST /audio/speech`
   - `auto` 模式按服务商选优先级，遇 404/405/501 自动换另一种风格重试。
   - Anthropic 无语音接口：`auto` 模式直接给出「切换浏览器本地」的明确提示（不发无效请求）。
5. **统一错误翻译**（`translateHttpError`）：401/402/403/404/405/429/5xx 中文可读提示（含 Anthropic 的 `{error:{message}}` 结构）。
6. **双通道输出解析**（`parseDualChannelReply`）：把模型回复按 `---TIP---` 拆成「可朗读正文」与「纠错提示」两段（口语练习场景专用，通用场景可忽略）。

## 快速使用

浏览器直接引入：

```html
<script src="./api.js"></script>
<script>
  const cfg = {
    api_key: 'sk-xxx',
    base_url: 'https://api.deepseek.com',   // 或任意 OpenAI 兼容地址
    provider: 'deepseek',                   // 预设 id，或 'custom'
    model: 'deepseek-chat',                 // 任意模型名
    asr_mode: 'auto',                       // auto | deepseek | openai | browser
    tts_mode: 'auto',                       // auto | deepseek | openai | browser
    tts_voice: 'stella'                     // stella(女) | tide(男)
  };

  // 1) 对话（返回 { spokenText, tipText }，已按 ---TIP--- 拆分）
  const reply = await TutorApi.chatWithTutor(messages, memoryData, cfg);

  // 2) 语音识别（传 16kHz 16-bit mono PCM WAV Blob）
  const { text } = await TutorApi.transcribeAudio(wavBlob, cfg);

  // 3) 语音合成（返回音频 Blob）
  const audioBlob = await TutorApi.synthesizeSpeech('Hello there!', cfg);

  // 4) 复盘提炼 JSON（自动 json_object 模式 + 400 回退）
  const delta = await TutorApi.extractMemorySummary(messages, memoryData, cfg);

  // 5) 连通性测试
  const ok = await TutorApi.testChatConnection(cfg);
</script>
```

主要导出：

| 导出 | 说明 |
|---|---|
| `PROVIDERS` / `ASR_MODES` / `TTS_MODES` | 预设与模式常量 |
| `resolveBase(url)` / `normalizeBaseUrl(url)` | Base URL 智能解析 |
| `getEndpoints(baseUrl)` | 返回 chat / dsAsr / dsTts / oaAsr / oaTts 全部端点 |
| `buildTutorSystemPrompt(data)` | 双通道口语 System Prompt |
| `chatWithTutor` / `transcribeAudio` / `synthesizeSpeech` | 三大核心调用 |
| `extractMemorySummary` / `testChatConnection` | 复盘与连通性 |
| `parseDualChannelReply` / `cleanForSpeech` | 回复拆分与朗读清洗 |

> 注意：`transcribeAudio` / `synthesizeSpeech` 的 `asr_mode` / `tts_mode` 传 `'browser'` 时会直接抛错（本地识别/朗读属于 UI 层职责，不在本模块内）。

## 测试

```bash
node test/test-api.js
```

覆盖：URL 解析、双通道解析、10 家预设、ASR 风格选择与 404 降级、TTS 端点与载荷、模式互斥、**Anthropic Messages 协议 20 项**，共 56 项断言。
