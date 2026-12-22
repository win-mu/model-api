(function (global) {
  'use strict';

  const TIP_DELIMITER = '---TIP---';

  /**
   * Provider presets. Any OpenAI-compatible endpoint works — pick 自定义 to enter it manually.
   */
  const PROVIDERS = [
    { id: 'deepseek', label: 'DeepSeek', base_url: 'https://api.deepseek.com', model: 'deepseek-chat' },
    { id: 'anthropic', label: 'Anthropic Claude（Messages 协议）', base_url: 'https://api.anthropic.com', model: 'claude-sonnet-4-5' },
    { id: 'moonshot', label: 'Kimi 月之暗面', base_url: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k' },
    { id: 'dashscope', label: '阿里通义千问', base_url: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
    { id: 'zhipu', label: '智谱 GLM', base_url: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash' },
    { id: 'openai', label: 'OpenAI', base_url: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
    { id: 'openrouter', label: 'OpenRouter（聚合多模型）', base_url: 'https://openrouter.ai/api/v1', model: 'deepseek/deepseek-chat-v3' },
    { id: 'siliconflow', label: '硅基流动 SiliconFlow', base_url: 'https://api.siliconflow.cn/v1', model: 'Qwen/Qwen2.5-7B-Instruct' },
    { id: 'ollama', label: 'Ollama 本地/局域网', base_url: 'http://localhost:11434/v1', model: 'qwen2.5' },
    { id: 'custom', label: '自定义（任意 OpenAI 兼容接口）', base_url: '', model: '' }
  ];

  const ASR_MODES = ['auto', 'deepseek', 'openai', 'browser'];
  const TTS_MODES = ['auto', 'deepseek', 'openai', 'browser'];

  /**
   * Resolve a user-entered base URL into endpoint prefixes.
   * - Bare origin (https://api.deepseek.com)          -> prefix = origin + "/v1"
   * - Explicit path  (https://open.bigmodel.cn/api/paas/v4)
   *                or (https://api.openai.com/v1)      -> prefix = that path (no extra /v1)
   * This makes every OpenAI-compatible vendor work without the user thinking about /v1.
   */
  function resolveBase(rawUrl) {
    let url = String(rawUrl || '').trim() || 'https://api.deepseek.com';
    url = url.replace(/\/+$/, '');
    let origin = url;
    let path = '';
    try {
      const u = new URL(url);
      origin = u.origin;
      path = u.pathname.replace(/\/+$/, '');
    } catch {
      // leave as-is; fetch() will produce a clear network error later
    }
    const prefix = path && path !== '/' ? `${origin}${path}` : `${origin}/v1`;
    const rootNoVersion = prefix.replace(/\/v\d+$/i, '');
    return { origin, prefix, rootNoVersion };
  }

  /** Back-compat alias: returns the canonical API prefix (e.g. https://api.openai.com/v1). */
  function normalizeBaseUrl(rawUrl) {
    return resolveBase(rawUrl).prefix;
  }

  function getEndpoints(baseUrl) {
    const b = resolveBase(baseUrl);
    return {
      prefix: b.prefix,
      chat: `${b.prefix}/chat/completions`,
      // DeepSeek-style official voice tools (also accepted by some proxies)
      dsAsr: `${b.rootNoVersion}/v1/tools/asr`,
      dsTts: `${b.rootNoVersion}/v1/tools/tts`,
      // OpenAI-compatible voice endpoints (widely supported by proxies/gateways)
      oaAsr: `${b.prefix}/audio/transcriptions`,
      oaTts: `${b.prefix}/audio/speech`
    };
  }

  function translateHttpError(status, detail) {
    if (status === 401) return 'API Key 无效或未填写，请前往「设置」检查（401）';
    if (status === 402) return '账户余额不足或额度用尽，请充值/检查套餐后再试（402）';
    if (status === 403) return '当前 Key 无权访问此接口（403）';
    if (status === 404) return '接口地址不存在，请检查 Base URL 与服务商选择（404）';
    if (status === 405) return '该接口不支持此请求方式，请检查服务商是否支持语音接口（405）';
    if (status === 429) return '请求过于频繁或已触发限流，请稍后再试（429）';
    if (status >= 500) return `服务端暂时繁忙（${status}），请稍后重试`;
    return detail ? `请求失败（${status}）：${detail}` : `请求失败（HTTP ${status}）`;
  }

  /** Endpoint-missing statuses worth retrying with the other voice API style. */
  function isMissingEndpoint(status) {
    return status === 404 || status === 405 || status === 501;
  }

  function pickVoiceStyles(mode, apiConfig) {
    if (mode === 'deepseek' || mode === 'openai') return [mode];
    const isDs =
      String(apiConfig.provider || '') === 'deepseek' ||
      String(apiConfig.base_url || '').includes('deepseek');
    return isDs ? ['deepseek', 'openai'] : ['openai', 'deepseek'];
  }

  /**
   * Anthropic Messages protocol support (Claude / Claude Code relays).
   * Anthropic is NOT OpenAI-compatible: POST /v1/messages with x-api-key header,
   * system prompt as a top-level field, and content returned as an array of blocks.
   */
  function isAnthropicStyle(apiConfig) {
    return (
      String((apiConfig && apiConfig.provider) || '') === 'anthropic' ||
      String((apiConfig && apiConfig.base_url) || '').includes('anthropic')
    );
  }

  const ANTHROPIC_VERSION = '2023-06-01';

  function buildChatEndpoint(apiConfig) {
    const eps = getEndpoints(apiConfig.base_url);
    return isAnthropicStyle(apiConfig) ? `${eps.prefix}/messages` : eps.chat;
  }

  function buildChatHeaders(apiConfig) {
    if (isAnthropicStyle(apiConfig)) {
      return {
        'x-api-key': apiConfig.api_key.trim(),
        'anthropic-version': ANTHROPIC_VERSION,
        // Required for direct browser (CORS) access to api.anthropic.com
        'anthropic-dangerous-direct-browser-access': 'true',
        'Content-Type': 'application/json'
      };
    }
    return {
      Authorization: `Bearer ${apiConfig.api_key.trim()}`,
      'Content-Type': 'application/json'
    };
  }

  /**
   * opts: { system, messages, temperature, max_tokens, jsonMode }
   * jsonMode (response_format json_object) is OpenAI-only and silently skipped for Anthropic.
   */
  function buildChatBody(apiConfig, opts) {
    const o = opts || {};
    const model = apiConfig.model || 'deepseek-chat';
    const messages = Array.isArray(o.messages) ? o.messages : [];

    if (isAnthropicStyle(apiConfig)) {
      const systemParts = [];
      if (o.system) systemParts.push(String(o.system));
      const convo = [];
      for (const m of messages) {
        if (m.role === 'system') systemParts.push(String(m.content || ''));
        else convo.push({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content || '') });
      }
      const body = {
        model,
        max_tokens: o.max_tokens || 1024,
        messages: convo
      };
      if (o.temperature !== undefined && o.temperature !== null) body.temperature = o.temperature;
      if (systemParts.length) body.system = systemParts.join('\n\n');
      return body;
    }

    const body = {
      model,
      messages: o.system ? [{ role: 'system', content: o.system }, ...messages] : messages,
      temperature: o.temperature,
      max_tokens: o.max_tokens
    };
    if (o.jsonMode) body.response_format = { type: 'json_object' };
    return body;
  }

  /** POST the chat request; returns the raw Response (network errors wrapped). */
  async function postChat(apiConfig, opts) {
    try {
      return await fetch(buildChatEndpoint(apiConfig), {
        method: 'POST',
        headers: buildChatHeaders(apiConfig),
        body: JSON.stringify(buildChatBody(apiConfig, opts))
      });
    } catch (err) {
      throw new Error(`对话网络请求失败：${err.message || '请检查网络'}`);
    }
  }

  /** Parse a chat Response into plain text; throws translated errors on !ok. */
  async function parseChatResponse(response) {
    if (!response.ok) {
      const detail = await readErrorMessage(response);
      throw new Error(translateHttpError(response.status, detail));
    }
    const json = await response.json();
    if (Array.isArray(json.content)) {
      // Anthropic Messages: content = [{ type: 'text', text }, ...]
      return json.content
        .filter((p) => p && p.type === 'text' && typeof p.text === 'string')
        .map((p) => p.text)
        .join('\n')
        .trim();
    }
    if (json && json.choices && json.choices[0] && json.choices[0].message) {
      return String(json.choices[0].message.content || '').trim();
    }
    return '';
  }

  async function readErrorMessage(response) {
    try {
      const text = await response.text();
      if (!text) return '';
      try {
        const json = JSON.parse(text);
        if (json.error && json.error.message) return json.error.message;
        if (json.message) return json.message;
        if (json.detail) return typeof json.detail === 'string' ? json.detail : JSON.stringify(json.detail);
      } catch {
        return text.slice(0, 160);
      }
      return text.slice(0, 160);
    } catch {
      return '';
    }
  }

  function assertApiKey(apiConfig) {
    if (!apiConfig || !apiConfig.api_key || !apiConfig.api_key.trim()) {
      throw new Error('请先在「设置」中填入 API Key');
    }
  }

  /**
   * Build the dual-channel System Prompt required for spoken practice.
   * Injects user_profile, expression_memory, recent_topic, and enforces `---TIP---`.
   */
  function buildTutorSystemPrompt(data) {
    const profile = data.user_profile || {};
    const mem = data.expression_memory || {};
    const targetLang = profile.target_language || 'English';
    const nativeLang = profile.native_language || 'Chinese';

    // Prioritize top weak words and mistakes so the prompt stays sharp & concise
    const topWeakWords = (mem.weak_words || []).slice(0, 8);
    const topMistakes = (mem.common_mistakes || []).slice(0, 6);
    const topChunks = (mem.saved_chunks || []).slice(0, 6);

    const memorySnapshot = {
      recent_topic: data.recent_topic || '暂无',
      weak_words: topWeakWords,
      common_mistakes: topMistakes,
      saved_chunks: topChunks
    };

    return [
      `你是一位陪伴用户练口语的母语级 ${targetLang} 语伴（用户的母语是 ${nativeLang}）。`,
      `【用户学习档案】`,
      `- 目标语言：${targetLang}`,
      `- 当前水平：${profile.current_level || 'B1'}`,
      `- 学习目标：${profile.goal || '日常交流'}`,
      `- 对话风格与纠错偏好：${profile.preferred_tone || '像朋友一样自然聊天，纠错简短温和'}`,
      ``,
      `【用户长期记忆账本（JSON）】`,
      JSON.stringify(memorySnapshot, null, 2),
      ``,
      `【必须严格遵守的双通道输出规则】`,
      `1. **第一部分（自然口语回复，会直接送去 TTS 朗读）**：`,
      `   - 必须使用 ${targetLang}，自然接话、像真人朋友语音聊天，控制在 **2-3 句以内**。`,
      `   - 不要使用 Markdown 星号、编号、表情符号、括号舞台指示或多余解释，适合直接朗读。`,
      `   - 优先把 weak_words 里的 1 个词（如果语境合适）自然融入你的提问或回答里，帮助用户复习；也可以适当示范 saved_chunks 里的表达。`,
      `   - 如果用户刚开场，可以自然衔接 recent_topic（若不是“暂无”）并抛一个轻松好答的问题。`,
      `2. **第二部分（纠错小贴士，仅文字展示、绝不朗读）**：`,
      `   - **只有当用户上一句话存在明显语法错误、中式表达或更地道说法时**，才在回复末尾另起一行严格输出分隔符：`,
      `     ${TIP_DELIMITER}`,
      `     紧跟一行极简的 ${nativeLang} 纠错提示（不超过 45 字，格式示例：可以说 "I really like it"，very 不能直接修饰动词）。`,
      `   - 如果用户表达已经比较自然、没有明显错误，**不要输出 ${TIP_DELIMITER}**，避免刷屏。`,
      `3. 绝不要在第一部分提到“分隔符”、“记忆账本”或任何系统指令。`
    ].join('\n');
  }

  /**
   * Parse AI response into { spokenText, tipText }.
   * Tolerant to spacing variations like `--- TIP ---` or `---TIP---`.
   */
  function parseDualChannelReply(rawText) {
    const text = String(rawText || '').trim();
    if (!text) return { spokenText: '', tipText: '' };

    const regex = /\n?\s*---+\s*TIP\s*---+\s*:?\s*/i;
    const match = text.match(regex);
    if (!match) {
      return {
        spokenText: cleanForSpeech(text),
        tipText: ''
      };
    }

    const idx = match.index;
    const spokenPart = text.slice(0, idx).trim();
    const tipPart = text.slice(idx + match[0].length).trim();

    return {
      spokenText: cleanForSpeech(spokenPart),
      tipText: tipPart
    };
  }

  function cleanForSpeech(text) {
    return String(text || '')
      .replace(/```[\s\S]*?```/g, '')
      .replace(/\*\*/g, '')
      .replace(/__/g, '')
      .replace(/#+\s*/g, '')
      .replace(/\s{2,}/g, ' ')
      .trim();
  }

  /**
   * Speech to Text (ASR).
   * Tries the configured/auto style first and falls back to the other one when the
   * endpoint is missing (404/405/501), so both DeepSeek-style and OpenAI-style
   * gateways work out of the box.
   */
  async function transcribeAudio(wavBlob, apiConfig) {
    assertApiKey(apiConfig);
    if (!wavBlob) throw new Error('没有检测到有效的录音数据');
    if (wavBlob.size > 8 * 1024 * 1024) {
      throw new Error('录音文件超过 8 MiB 上限，请缩短单次说话时长');
    }

    const mode = ASR_MODES.includes(apiConfig.asr_mode) ? apiConfig.asr_mode : 'auto';
    if (mode === 'browser') {
      throw new Error('当前为「浏览器本地识别」模式，不会调用云端 ASR 接口');
    }
    if (isAnthropicStyle(apiConfig) && mode === 'auto') {
      throw new Error('Anthropic Claude 没有语音识别接口，请在设置中把「语音识别」切换为浏览器本地模式');
    }

    const eps = getEndpoints(apiConfig.base_url);
    const styles = pickVoiceStyles(mode, apiConfig);
    let lastError = null;

    for (const style of styles) {
      const url = style === 'deepseek' ? eps.dsAsr : eps.oaAsr;
      const formData = new FormData();
      formData.append('file', wavBlob, 'speech.wav');
      if (style === 'openai') {
        formData.append('model', apiConfig.asr_model || 'whisper-1');
      }

      let response;
      try {
        response = await fetch(url, {
          method: 'POST',
          headers: { Authorization: `Bearer ${apiConfig.api_key.trim()}` },
          body: formData
        });
      } catch (err) {
        lastError = new Error(`语音识别网络请求失败：${err.message || '请检查网络或 CORS 配置'}`);
        continue; // maybe the other style's host path is the reachable one
      }

      if (!response.ok) {
        const detail = await readErrorMessage(response);
        const err = new Error(translateHttpError(response.status, detail));
        if (isMissingEndpoint(response.status) && styles.length > 1) {
          lastError = err;
          continue; // endpoint not offered here — try the other style
        }
        throw err;
      }

      const data = await response.json();
      const transcript =
        typeof data.text === 'string'
          ? data.text.trim()
          : typeof data.transcript === 'string'
            ? data.transcript.trim()
            : '';
      return {
        text: transcript,
        durationMs: data.duration_ms || 0,
        requestId: data.request_id || '',
        style
      };
    }

    throw lastError || new Error('语音识别失败，请检查服务商是否支持 ASR 接口，或在设置中改用「浏览器本地识别」');
  }

  /**
   * Chat — OpenAI style POST /chat/completions or Anthropic style POST /messages,
   * chosen automatically from apiConfig.provider / base_url.
   */
  async function chatWithTutor(historyMessages, memoryData, apiConfig) {
    assertApiKey(apiConfig);
    const systemPrompt = buildTutorSystemPrompt(memoryData);

    // Keep recent 16 messages for low latency and natural context
    const recent = (historyMessages || []).slice(-16).map((m) => ({
      role: m.role,
      content: m.content
    }));

    const response = await postChat(apiConfig, {
      system: systemPrompt,
      messages: recent,
      temperature: 0.75,
      max_tokens: 260
    });
    const rawReply = await parseChatResponse(response);

    const parsed = parseDualChannelReply(rawReply);
    if (!parsed.spokenText) {
      throw new Error('模型返回了空回复，请重试');
    }
    return parsed;
  }

  /**
   * Text to Speech (TTS).
   * - deepseek style: POST /v1/tools/tts  -> audio/wav
   * - openai style:   POST /audio/speech  -> audio/* (mp3)
   * Auto mode falls back when the endpoint is missing.
   */
  async function synthesizeSpeech(text, apiConfig) {
    assertApiKey(apiConfig);
    const clean = cleanForSpeech(text);
    if (!clean) throw new Error('朗读文本为空');

    const mode = TTS_MODES.includes(apiConfig.tts_mode) ? apiConfig.tts_mode : 'auto';
    if (mode === 'browser') {
      throw new Error('当前为「浏览器本地朗读」模式，不会调用云端 TTS 接口');
    }
    if (isAnthropicStyle(apiConfig) && mode === 'auto') {
      throw new Error('Anthropic Claude 没有语音合成接口，请在设置中把「语音朗读」切换为浏览器本地模式');
    }

    const eps = getEndpoints(apiConfig.base_url);
    const styles = pickVoiceStyles(mode, apiConfig);
    const openaiVoice = apiConfig.tts_voice === 'tide' ? 'onyx' : 'nova';
    let lastError = null;

    for (const style of styles) {
      const url = style === 'deepseek' ? eps.dsTts : eps.oaTts;
      const payload =
        style === 'deepseek'
          ? {
              text: clean,
              voice_id: apiConfig.tts_voice === 'tide' ? 'tide' : 'stella',
              format: 'wav',
              filter_markdown: true
            }
          : {
              model: apiConfig.tts_model || 'tts-1',
              voice: openaiVoice,
              input: clean
            };

      let response;
      try {
        response = await fetch(url, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiConfig.api_key.trim()}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify(payload)
        });
      } catch (err) {
        lastError = new Error(`语音合成网络请求失败：${err.message || '请检查网络'}`);
        continue;
      }

      if (!response.ok) {
        const detail = await readErrorMessage(response);
        const err = new Error(translateHttpError(response.status, detail));
        if (isMissingEndpoint(response.status) && styles.length > 1) {
          lastError = err;
          continue;
        }
        throw err;
      }

      const blob = await response.blob();
      if (!blob || blob.size === 0) {
        throw new Error('TTS 返回了空音频');
      }
      return blob;
    }

    throw lastError || new Error('语音合成失败，请检查服务商是否支持 TTS 接口，或在设置中改用「浏览器本地朗读」');
  }

  /**
   * Analyze the current conversation and extract incremental JSON memory updates.
   */
  async function extractMemorySummary(historyMessages, memoryData, apiConfig) {
    assertApiKey(apiConfig);

    const userTurns = (historyMessages || []).filter((m) => m.role === 'user');
    if (userTurns.length === 0) {
      throw new Error('本轮还没有你的发言，先说几句再来总结吧');
    }

    const transcriptLines = (historyMessages || [])
      .slice(-30)
      .map((m) => {
        const who = m.role === 'user' ? 'User' : 'Tutor';
        const tipPart = m.tip ? ` [当时纠错提示: ${m.tip}]` : '';
        return `${who}: ${m.content}${tipPart}`;
      })
      .join('\n');

    const profile = memoryData.user_profile || {};
    const systemPrompt = [
      '你是语言学习复盘助手。请仔细分析下面这段口语对练记录，提炼本轮值得沉淀进长期记忆账本的**增量数据**。',
      `目标语言：${profile.target_language || 'English'}；母语：${profile.native_language || 'Chinese'}；水平：${profile.current_level || 'B1'}。`,
      '',
      '【严格输出要求】',
      '1. 只输出一个合法的 JSON 对象，不要包含任何 Markdown 代码块或多余文字。',
      '2. 字段结构如下（没有新增的数组返回 []）：',
      '{',
      '  "weak_words": [',
      '    { "word": "生词或表达不清的词", "meaning": "简短中文释义", "miss_count": 1 }',
      '  ],',
      '  "common_mistakes": [',
      '    { "user_said": "用户原话中有问题的片段", "better": "更地道正确的说法", "reason": "简短中文原因", "count": 1 }',
      '  ],',
      '  "saved_chunks": [',
      '    { "phrase": "本轮出现且值得记住的地道短语/句型", "context": "使用场景简述", "used_count": 1 }',
      '  ],',
      '  "recent_topic": "用10-20个中文字概括本次聊的核心话题（方便下次衔接）",',
      '  "session_note": "给用户的一句简短鼓励和本次重点复习建议（30-50字）"',
      '}',
      '3. 只提炼真实在对话中出现过的错题/生词/好表达，宁缺毋滥；不要编造内容。'
    ].join('\n');

    const existingHint = JSON.stringify({
      existing_weak_words: (memoryData.expression_memory.weak_words || []).map((w) => w.word).slice(0, 20),
      existing_mistakes: (memoryData.expression_memory.common_mistakes || []).map((m) => m.user_said).slice(0, 15)
    });

    const userMessage = `【已有记忆摘要（用于判断是否重复出现）】\n${existingHint}\n\n【本轮对话记录】\n${transcriptLines}`;

    const callOnce = async (withJsonMode) =>
      postChat(apiConfig, {
        system: systemPrompt,
        messages: [{ role: 'user', content: userMessage }],
        temperature: 0.2,
        max_tokens: 900,
        jsonMode: withJsonMode
      });

    let response;
    try {
      response = await callOnce(true);
      // Fallback if a custom OpenAI-compatible endpoint rejects response_format
      // (Anthropic never receives response_format, so this only affects OpenAI-style gateways)
      if (!response.ok && response.status === 400) {
        response = await callOnce(false);
      }
    } catch (err) {
      throw new Error(`复盘请求失败：${err.message || '请检查网络'}`);
    }

    const rawContent = await parseChatResponse(response);
    return global.TutorStorage.extractJsonFromLLM(rawContent);
  }

  async function testChatConnection(apiConfig) {
    assertApiKey(apiConfig);
    const response = await postChat(apiConfig, {
      messages: [{ role: 'user', content: 'Say "OK" in one word.' }],
      max_tokens: 20
    });
    const text = await parseChatResponse(response);
    return text || 'OK';
  }

  global.TutorApi = {
    TIP_DELIMITER,
    PROVIDERS,
    ASR_MODES,
    TTS_MODES,
    isAnthropicStyle,
    resolveBase,
    normalizeBaseUrl,
    getEndpoints,
    buildTutorSystemPrompt,
    parseDualChannelReply,
    transcribeAudio,
    chatWithTutor,
    synthesizeSpeech,
    extractMemorySummary,
    testChatConnection
  };
})(window);
