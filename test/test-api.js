// Logic tests for model-api (standalone API layer)
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..');
let pass = 0;
let fail = 0;
function ok(cond, msg) {
  if (cond) {
    pass++;
    console.log('  PASS ' + msg);
  } else {
    fail++;
    console.log('  FAIL ' + msg);
  }
}

// ---- browser/node stubs ----
global.window = global;

function load(f) {
  const code = fs.readFileSync(path.join(DIR, f), 'utf8');
  (0, eval)(code);
}

load('api.js');
const Api = global.TutorApi;

console.log('\n[1] resolveBase / getEndpoints');
ok(Api.resolveBase('https://api.deepseek.com').prefix === 'https://api.deepseek.com/v1', 'bare deepseek -> +/v1');
ok(Api.resolveBase('https://api.deepseek.com/v1').prefix === 'https://api.deepseek.com/v1', 'deepseek with /v1 stays');
ok(Api.resolveBase('https://api.openai.com/v1').prefix === 'https://api.openai.com/v1', 'openai /v1 stays');
ok(Api.resolveBase('https://open.bigmodel.cn/api/paas/v4').prefix === 'https://open.bigmodel.cn/api/paas/v4', 'GLM /api/paas/v4 kept');
ok(Api.resolveBase('https://dashscope.aliyuncs.com/compatible-mode/v1').prefix === 'https://dashscope.aliyuncs.com/compatible-mode/v1', 'dashscope path kept');
ok(Api.resolveBase('https://api.deepseek.com/').prefix === 'https://api.deepseek.com/v1', 'trailing slash handled');
ok(Api.resolveBase('').prefix === 'https://api.deepseek.com/v1', 'empty -> deepseek default');

const eps = Api.getEndpoints('https://api.openai.com/v1');
ok(eps.chat === 'https://api.openai.com/v1/chat/completions', 'openai chat URL');
ok(eps.oaAsr === 'https://api.openai.com/v1/audio/transcriptions', 'openai asr URL');
ok(eps.oaTts === 'https://api.openai.com/v1/audio/speech', 'openai tts URL');
ok(eps.dsAsr === 'https://api.openai.com/v1/tools/asr', 'deepseek-style asr derived from openai base');

const eps2 = Api.getEndpoints('https://api.deepseek.com');
ok(eps2.chat === 'https://api.deepseek.com/v1/chat/completions', 'deepseek chat URL');
ok(eps2.dsAsr === 'https://api.deepseek.com/v1/tools/asr', 'deepseek asr URL');
ok(eps2.dsTts === 'https://api.deepseek.com/v1/tools/tts', 'deepseek tts URL');

console.log('\n[2] parseDualChannelReply');
const p1 = Api.parseDualChannelReply('I really like it.\n---TIP---\nvery 不能直接修饰动词');
ok(p1.spokenText === 'I really like it.' && p1.tipText === 'very 不能直接修饰动词', 'dual channel split');
const p2 = Api.parseDualChannelReply('Hello there!');
ok(p2.spokenText === 'Hello there!' && p2.tipText === '', 'no tip');

console.log('\n[3] PROVIDERS / mode constants');
ok(Array.isArray(Api.PROVIDERS) && Api.PROVIDERS.length === 10, '10 provider presets');
ok(Api.PROVIDERS.every((p) => p.id && p.label !== undefined), 'presets have id/label');
ok(Api.PROVIDERS.some((p) => p.id === 'anthropic'), 'anthropic preset present');
ok(Api.ASR_MODES.join(',') === 'auto,deepseek,openai,browser', 'asr modes');
ok(Api.TTS_MODES.join(',') === 'auto,deepseek,openai,browser', 'tts modes');

console.log('\n[4] ASR style selection with mocked fetch');
const fakeWav = new Blob([new Uint8Array(1024)], { type: 'audio/wav' });
const calls = [];
function makeRes(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() { return body; },
    async text() { return JSON.stringify(body); },
    async blob() { return new Blob([new Uint8Array(64)], { type: 'audio/wav' }); }
  };
}

async function runAsr(cfg, responders) {
  calls.length = 0;
  global.fetch = async (url, opts) => {
    calls.push({ url, opts });
    const r = responders.shift();
    if (!r) throw new Error('unexpected extra call: ' + url);
    return r(url, opts);
  };
  try {
    const res = await Api.transcribeAudio(fakeWav, cfg);
    return { res, err: null };
  } catch (err) {
    return { res: null, err };
  }
}

(async () => {
  let out = await runAsr(
    { api_key: 'sk', base_url: 'https://api.deepseek.com', provider: 'deepseek', asr_mode: 'auto' },
    [() => makeRes(200, { text: 'hello world' })]
  );
  ok(calls.length === 1 && calls[0].url === 'https://api.deepseek.com/v1/tools/asr', 'auto+deepseek -> /v1/tools/asr');
  ok(out.res && out.res.text === 'hello world' && out.res.style === 'deepseek', 'deepseek asr parsed');

  out = await runAsr(
    { api_key: 'sk', base_url: 'https://api.openai.com/v1', provider: 'openai', asr_mode: 'auto' },
    [() => makeRes(200, { text: 'hi' })]
  );
  ok(calls.length === 1 && calls[0].url === 'https://api.openai.com/v1/audio/transcriptions', 'auto+openai -> /audio/transcriptions');
  ok(out.res && out.res.style === 'openai', 'openai asr style');

  out = await runAsr(
    { api_key: 'sk', base_url: 'https://gateway.example.com/v1', provider: 'custom', asr_mode: 'auto' },
    [
      () => makeRes(404, { error: 'nope' }),
      () => makeRes(200, { text: 'fallback ok' })
    ]
  );
  ok(calls.length === 2, 'fallback triggered on 404');
  ok(calls[1].url === 'https://gateway.example.com/v1/tools/asr', 'second call is deepseek-style');
  ok(out.res && out.res.text === 'fallback ok' && out.res.style === 'deepseek', 'fallback result parsed');

  out = await runAsr(
    { api_key: 'sk', base_url: 'https://api.deepseek.com', provider: 'deepseek', asr_mode: 'browser' },
    []
  );
  ok(out.err && /浏览器本地识别/.test(out.err.message), 'browser asr mode refuses cloud call');

  out = await runAsr(
    { api_key: 'sk', base_url: 'https://api.deepseek.com', provider: 'deepseek', asr_mode: 'deepseek' },
    [() => makeRes(404, { error: 'nf' })]
  );
  ok(out.err && calls.length === 1, 'explicit mode does not fall back');

  console.log('\n[5] TTS style selection with mocked fetch');
  async function runTts(cfg, responders) {
    calls.length = 0;
    global.fetch = async (url, opts) => {
      calls.push({ url, opts, body: opts && opts.body });
      const r = responders.shift();
      if (!r) throw new Error('unexpected extra call: ' + url);
      return r(url, opts);
    };
    try {
      const res = await Api.synthesizeSpeech('Hello there', cfg);
      return { res, err: null };
    } catch (err) {
      return { res: null, err };
    }
  }

  out = await runTts(
    { api_key: 'sk', base_url: 'https://api.deepseek.com', provider: 'deepseek', tts_mode: 'auto', tts_voice: 'tide' },
    [() => makeRes(200, {})]
  );
  ok(calls.length === 1 && calls[0].url === 'https://api.deepseek.com/v1/tools/tts', 'deepseek tts URL');
  const dsBody = JSON.parse(calls[0].body);
  ok(dsBody.voice_id === 'tide' && dsBody.format === 'wav', 'deepseek tts payload');

  out = await runTts(
    { api_key: 'sk', base_url: 'https://api.openai.com/v1', provider: 'openai', tts_mode: 'auto', tts_voice: 'stella' },
    [() => makeRes(200, {})]
  );
  ok(calls.length === 1 && calls[0].url === 'https://api.openai.com/v1/audio/speech', 'openai tts URL');
  const oaBody = JSON.parse(calls[0].body);
  ok(oaBody.model === 'tts-1' && oaBody.voice === 'nova' && oaBody.input === 'Hello there', 'openai tts payload');

  out = await runTts(
    { api_key: 'sk', base_url: 'https://api.deepseek.com', provider: 'deepseek', tts_mode: 'browser' },
    []
  );
  ok(out.err && /浏览器本地朗读/.test(out.err.message), 'browser tts mode refuses cloud call');

  out = await runTts(
    { api_key: 'sk', base_url: 'https://api.deepseek.com', provider: 'deepseek', tts_mode: 'auto', tts_voice: 'stella' },
    [() => makeRes(429, { error: 'rate limited' })]
  );
  ok(out.err && /限流/.test(out.err.message), 'HTTP error translated to readable Chinese');

  console.log('\n[6] Anthropic Messages protocol (Claude)');
  const anthropicCfg = {
    api_key: 'sk-ant-xxx',
    base_url: 'https://api.anthropic.com',
    provider: 'anthropic',
    model: 'claude-sonnet-4-5',
    asr_mode: 'auto',
    tts_mode: 'auto',
    tts_voice: 'stella'
  };
  ok(Api.isAnthropicStyle(anthropicCfg) === true, 'isAnthropicStyle detects provider');
  ok(Api.isAnthropicStyle({ provider: 'custom', base_url: 'https://api.anthropic.com/v1' }) === true, 'detects by base_url too');
  ok(Api.resolveBase('https://api.anthropic.com').prefix === 'https://api.anthropic.com/v1', 'anthropic base -> +/v1');

  // chatWithTutor over Messages protocol
  calls.length = 0;
  global.fetch = async (url, opts) => {
    calls.push({ url, opts, headers: opts.headers, body: JSON.parse(opts.body) });
    return {
      ok: true,
      status: 200,
      async json() {
        return { type: 'message', content: [{ type: 'text', text: "Sure, let's chat!" }] };
      },
      async text() { return '{}'; }
    };
  };
  const memData = {
    user_profile: { target_language: 'English', native_language: 'Chinese' },
    expression_memory: { weak_words: [], common_mistakes: [], saved_chunks: [] },
    recent_topic: 'travel'
  };
  const reply = await Api.chatWithTutor(
    [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'hello' },
      { role: 'user', content: 'how are you' }
    ],
    memData,
    anthropicCfg
  );
  ok(calls.length === 1, 'single chat request');
  ok(calls[0].url === 'https://api.anthropic.com/v1/messages', 'POST /v1/messages endpoint');
  ok(calls[0].headers['x-api-key'] === 'sk-ant-xxx', 'x-api-key header');
  ok(calls[0].headers['anthropic-version'] === '2023-06-01', 'anthropic-version header');
  ok(calls[0].headers['anthropic-dangerous-direct-browser-access'] === 'true', 'browser CORS header');
  ok(!calls[0].headers.Authorization, 'no Bearer Authorization header');
  ok(typeof calls[0].body.system === 'string' && calls[0].body.system.length > 0, 'system as top-level field');
  ok(calls[0].body.messages.every((m) => m.role === 'user' || m.role === 'assistant'), 'only user/assistant messages');
  ok(calls[0].body.messages.length === 3, 'conversation messages preserved');
  ok(!('response_format' in calls[0].body), 'no OpenAI response_format for Claude');
  ok(calls[0].body.model === 'claude-sonnet-4-5', 'model passed through');
  ok(reply.spokenText === "Sure, let's chat!" && reply.tipText === '', 'anthropic content[] blocks joined & parsed');

  // testChatConnection over Messages protocol
  calls.length = 0;
  global.fetch = async (url, opts) => {
    calls.push({ url, opts, body: JSON.parse(opts.body) });
    return {
      ok: true,
      status: 200,
      async json() { return { content: [{ type: 'text', text: 'OK' }] }; },
      async text() { return '{}'; }
    };
  };
  const conn = await Api.testChatConnection(anthropicCfg);
  ok(conn === 'OK', 'testChatConnection parses Claude response');
  ok(calls[0].url === 'https://api.anthropic.com/v1/messages', 'connection test uses /messages');

  // Anthropic has no voice endpoints -> clear guidance instead of two 404s
  calls.length = 0;
  global.fetch = async () => { calls.push('called'); throw new Error('should not fetch'); };
  out = await runAsr(anthropicCfg, []);
  ok(out.err && /浏览器本地模式/.test(out.err.message) && calls.length === 0, 'anthropic asr auto -> clear guidance, no fetch');
  out = await runTts(anthropicCfg, []);
  ok(out.err && /浏览器本地模式/.test(out.err.message) && calls.length === 0, 'anthropic tts auto -> clear guidance, no fetch');

  // Anthropic error shape {type:'error',error:{message}} translated
  out = await runAsr(
    { ...anthropicCfg, asr_mode: 'openai' },
    [() => makeRes(401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } })]
  );
  ok(out.err && /API Key 无效/.test(out.err.message), 'anthropic auth error translated');

  console.log(`\n===== RESULT: ${pass} passed, ${fail} failed =====`);
  process.exit(fail ? 1 : 0);
})();
