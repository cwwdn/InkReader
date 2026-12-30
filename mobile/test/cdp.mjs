// 极简 CDP 测试助手（无第三方依赖，依赖 Node 22 内置 WebSocket）
import fs from 'node:fs';

export async function connectPage(port) {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`);
  const list = await res.json();
  const page = list.find(t => t.type === 'page');
  if (!page) throw new Error('未找到可用的页面目标');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = (e) => reject(new Error(`CDP WebSocket 连接失败：${e?.message || 'error'}`));
  });
  let seq = 0;
  const pending = new Map();
  const handlers = new Map();
  const errors = [];
  const consoleLogs = [];

  ws.onmessage = (ev) => {
    const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data));
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message || 'CDP error'));
      else resolve(msg.result);
      return;
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails;
      errors.push(d.exception?.description || d.text || 'exception');
    }
    if (msg.method === 'Runtime.consoleAPICalled') {
      const text = (msg.params.args || []).map(a => a.value ?? a.description ?? '').join(' ');
      consoleLogs.push(`[${msg.params.type}] ${text}`);
      if (msg.params.type === 'error') errors.push(text);
    }
    const hs = handlers.get(msg.method);
    if (hs) for (const h of hs) h(msg.params);
  };

  function send(method, params = {}) {
    const id = ++seq;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }
  function on(method, cb) {
    if (!handlers.has(method)) handlers.set(method, []);
    handlers.get(method).push(cb);
  }

  async function evaluate(expression, { awaitPromise = true } = {}) {
    const r = await send('Runtime.evaluate', {
      expression,
      awaitPromise,
      returnByValue: true,
      userGesture: true
    });
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || '页面脚本异常');
    }
    return r.result?.value;
  }

  async function waitFor(expression, timeoutMs = 15000, stepMs = 150) {
    const start = Date.now();
    let lastErr = null;
    while (Date.now() - start < timeoutMs) {
      try {
        const v = await evaluate(`Boolean(${expression})`);
        if (v) return true;
      } catch (e) { lastErr = e; }
      await new Promise(r => setTimeout(r, stepMs));
    }
    throw new Error(`waitFor 超时：${expression}${lastErr ? `（${lastErr.message}）` : ''}`);
  }

  async function screenshot(file) {
    const { data } = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
    return file;
  }

  return { send, on, evaluate, waitFor, screenshot, errors, consoleLogs, close: () => ws.close() };
}

export async function setupPage(cdp, { url, width = 390, height = 844, dpr = 2, mobile = true }) {
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Log.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: dpr, mobile,
    screenWidth: width, screenHeight: height
  });
  if (mobile) {
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await cdp.send('Emulation.setEmitTouchEventsForMouse', { enabled: true, configuration: 'mobile' });
  }
  await cdp.send('Page.navigate', { url });
  await new Promise(r => setTimeout(r, 800));
}
