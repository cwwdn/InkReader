// 安卓 WebView 的 speechSynthesis 兼容层：把浏览器标准的语音合成 API 映射到原生 InkNative.ttsSpeak，
// 这样桌面版的“朗读 / 查词发音”代码无需修改即可在手机出声，并补上 WebView 缺失的暂停 / 继续能力。
import { getNative } from './native.js';

const MAX_CHUNK = 180;

function splitText(text) {
  const src = String(text || '').replace(/\s+/g, ' ').trim();
  if (!src) return [];
  if (src.length <= MAX_CHUNK) return [src];
  const parts = src.match(/[^。！？!?；;.\n]+[。！？!?；;.\n]*|[。！？!?；;.\n]+/g) || [src];
  const chunks = [];
  let cur = '';
  for (const part of parts) {
    if ((cur + part).length <= MAX_CHUNK) { cur += part; continue; }
    if (cur) { chunks.push(cur); cur = ''; }
    let rest = part;
    while (rest.length > MAX_CHUNK) {
      chunks.push(rest.slice(0, MAX_CHUNK));
      rest = rest.slice(MAX_CHUNK);
    }
    cur = rest;
  }
  if (cur) chunks.push(cur);
  return chunks.length ? chunks : [src.slice(0, MAX_CHUNK)];
}

class InkUtterance {
  constructor(text) {
    this.text = String(text == null ? '' : text);
    this.lang = 'zh-CN';
    this.rate = 1;
    this.pitch = 1;
    this.volume = 1;
    this.voice = null;
    this.onstart = null;
    this.onend = null;
    this.onerror = null;
    this.onpause = null;
    this.onresume = null;
    this.onboundary = null;
  }
}

export function installNativeTts() {
  const native = getNative();
  if (!native) return false;

  const state = {
    queue: [],
    current: null,
    paused: false,
    seq: 0
  };
  const pending = new Map(); // utterance chunk id → chunk 任务

  function safeCall(fn, arg) {
    try { if (typeof fn === 'function') fn(arg); } catch { /* ignore */ }
  }

  function finishChunk(cur) {
    if (cur !== state.current || state.paused) return;
    const u = cur.utterance;
    cur.index++;
    if (cur.index >= cur.chunks.length) {
      state.current = null;
      safeCall(u.onend, { type: 'end', utterance: u });
      startNext();
      return;
    }
    speakChunk(cur);
  }

  function failChunk(cur, message) {
    if (cur !== state.current) return;
    state.current = null;
    state.paused = false;
    safeCall(cur.utterance.onerror, { type: 'error', utterance: cur.utterance, error: message || 'synthesis-failed' });
    startNext();
  }

  function speakChunk(cur) {
    const text = cur.chunks[cur.index] || '';
    if (!text) { finishChunk(cur); return; }
    const id = `${cur.id}-${cur.index}`;
    pending.set(id, cur);
    const u = cur.utterance;
    try {
      const p = native.ttsSpeak({
        text,
        lang: u.lang || 'zh-CN',
        rate: Number(u.rate) || 1,
        pitch: Number(u.pitch) || 1,
        id
      });
      if (p && typeof p.catch === 'function') {
        p.catch((err) => {
          if (!pending.has(id)) return;
          pending.delete(id);
          failChunk(cur, String(err?.message || err || ''));
        });
      }
    } catch (err) {
      pending.delete(id);
      failChunk(cur, String(err?.message || err || ''));
    }
  }

  function startNext() {
    if (state.paused || state.current) return;
    const u = state.queue.shift();
    if (!u) return;
    const chunks = splitText(u.text);
    if (!chunks.length) {
      safeCall(u.onend, { type: 'end', utterance: u });
      startNext();
      return;
    }
    const cur = { utterance: u, chunks, index: 0, id: `t${++state.seq}-${Date.now()}` };
    state.current = cur;
    safeCall(u.onstart, { type: 'start', utterance: u });
    speakChunk(cur);
  }

  try {
    native.addListener('ttsEvent', (data) => {
      const id = String(data?.id || '');
      const event = String(data?.event || '');
      const cur = pending.get(id);
      if (!cur) return;
      if (event === 'done') {
        pending.delete(id);
        finishChunk(cur);
      } else if (event === 'error') {
        pending.delete(id);
        failChunk(cur);
      }
    });
  } catch (err) {
    console.warn('[tts] 监听原生朗读事件失败', err);
  }

  const synth = {
    get speaking() { return Boolean(state.current); },
    get pending() { return state.queue.length > 0; },
    get paused() { return state.paused; },
    onvoiceschanged: null,
    _voices: [{ name: '系统语音', lang: 'zh-CN', default: true, localService: true, voiceURI: 'system' }],
    getVoices() { return this._voices; },
    speak(utterance) {
      if (!utterance) return;
      if (!(utterance instanceof InkUtterance)) {
        const u = new InkUtterance(utterance.text);
        if (utterance.lang) u.lang = utterance.lang;
        if (utterance.rate) u.rate = utterance.rate;
        if (utterance.pitch) u.pitch = utterance.pitch;
        if (utterance.voice) u.voice = utterance.voice;
        u.onstart = utterance.onstart || null;
        u.onend = utterance.onend || null;
        u.onerror = utterance.onerror || null;
        utterance = u;
      }
      state.paused = false;
      state.queue.push(utterance);
      startNext();
    },
    cancel() {
      const cur = state.current;
      state.current = null;
      const queued = state.queue.splice(0);
      state.paused = false;
      pending.clear();
      try { native.ttsStop(); } catch { /* ignore */ }
      if (cur) safeCall(cur.utterance.onend, { type: 'end', utterance: cur.utterance });
      for (const u of queued) safeCall(u.onend, { type: 'end', utterance: u });
    },
    pause() {
      if (!state.current || state.paused) return;
      state.paused = true;
      pending.clear();
      try { native.ttsStop(); } catch { /* ignore */ }
      safeCall(state.current.utterance.onpause, { type: 'pause', utterance: state.current.utterance });
    },
    resume() {
      if (!state.current || !state.paused) return;
      state.paused = false;
      const cur = state.current;
      safeCall(cur.utterance.onresume, { type: 'resume', utterance: cur.utterance });
      // 重新朗读被暂停打断的那一句
      speakChunk(cur);
    }
  };

  try {
    Object.defineProperty(window, 'speechSynthesis', { value: synth, configurable: true, writable: true });
  } catch { try { window.speechSynthesis = synth; } catch { /* ignore */ } }
  try {
    Object.defineProperty(window, 'SpeechSynthesisUtterance', { value: InkUtterance, configurable: true, writable: true });
  } catch { try { window.SpeechSynthesisUtterance = InkUtterance; } catch { /* ignore */ } }

  return true;
}
