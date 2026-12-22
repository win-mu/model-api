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
ok(Array.isArray(Api.PROVIDERS) && Api.PROVIDERS.length === 9, '9 provider presets');
ok(Api.PROVIDERS.every((p) => p.id && p.label !== undefined), 'presets have id/label');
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

  console.log(`\n===== RESULT: ${pass} passed, ${fail} failed =====`);
  process.exit(fail ? 1 : 0);
})();
