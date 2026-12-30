// 墨阅 · 手机端阅读交互层
// 只作用于窄屏：把桌面版挤在一行的图标工具栏重构成「顶部返回 + 底部大按钮操作栏 + 版式底部面板」，
// 所有设置都转发给桌面版已有的控件（隐藏的按钮 / 滑杆），因此保存、分页重排、主题等逻辑完全复用。
import { getNative } from './native.js';

const $ = (id) => document.getElementById(id);
// 大屏手机横屏仍应保持触屏交互；不能仅凭 900px 宽度把手机切回桌面版。
const COMPACT_QUERY = '(max-width: 900px), (hover: none) and (pointer: coarse) and (max-width: 1200px)';
const narrow = () => window.matchMedia(COMPACT_QUERY).matches;
const root = document.documentElement;
const toast = (msg) => { try { window.__inkToast?.(msg); } catch { /* ignore */ } };

function svg(path, size = 22) {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" style="width:${size}px;height:${size}px"><path d="${path}"/></svg>`;
}
const ICON = {
  toc: svg('M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01'),
  bookmark: svg('M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z'),
  style: '<span class="imb-aa">Aa</span>',
  tts: svg('M11 5 6 9H2v6h4l5 4V5zM15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14'),
  more: svg('M4 7h16M4 12h16M4 17h16')
};

const THEMES = [
  ['light', '纸白', '#f7f5ef'], ['sepia', '米黄', '#f2e4c9'], ['green', '豆沙绿', '#dcebd8'],
  ['cyan', '天青', '#dceaf0'], ['rose', '淡粉', '#f4e0e0'], ['gray', '浅灰', '#e6e6e6'],
  ['ivory', '象牙白', '#fbf6ec'], ['lavender', '藕荷', '#f3effa'],
  ['dark', '夜间', '#26282b'], ['darkgreen', '墨绿夜读', '#1d3029'],
  ['nightblue', '藏蓝夜读', '#131c2b'], ['oled', '纯黑省电', '#000000']
];

// 6 套正文字体：桌面设置抽屉与手机版式面板共用同一组 id
const FONTS = [
  ['serif', '宋体', '--font-serif'], ['sans', '黑体', '--font-sans'], ['kai', '楷体', '--font-kai'],
  ['fangsong', '仿宋', '--font-fangsong'], ['rounded', '圆体', '--font-rounded'], ['ming', '明体', '--font-ming'],
  ['custom', '自定义', '--font-custom']
];
const FONT_PRESETS = [['小', 14], ['标准', 18], ['大', 22], ['超大', 28]];
const BG_PRESETS = ['#fbf6ec', '#f3effa', '#e3f0e2', '#f2e4c9', '#131c2b', '#000000'];

const TURN_MODES = [
  ['flip', '仿真'],
  ['slide', '左右滑动'],
  ['vscroll', '上下滑动'],
  ['fade', '淡入'],
  ['none', '无动画']
];

const SEGMENTS = [
  ['fontFamilyOptions', '字体', FONTS.map(([v, l]) => [v, l])],
  ['indentOptions', '首行缩进', [['yes', '缩进两字'], ['no', '不缩进']]],
  ['viewModeOptions', '阅读方式', [['scroll', '上下滚动'], ['paginated', '翻页书本']]],
  ['pageEffectOptions', '翻页效果', [['flip', '仿真翻书'], ['fade', '淡入淡出'], ['slide', '平滑平移'], ['none', '无动画']]]
];

function sec(title, extra = '') {
  return `<section class="ims-sec"><div class="ims-label">${title}${extra}</div>`;
}

function buildSheet() {
  const sheet = document.createElement('div');
  sheet.id = 'inkMSheet';
  sheet.className = 'ink-m-sheet';
  sheet.hidden = true;
  sheet.innerHTML = `
    <div class="ims-backdrop" data-close="1"></div>
    <div class="ims-card">
      <div class="ims-handle" data-close="1"><i></i></div>
      <div class="ims-head"><strong>阅读版式</strong><button class="ims-done" data-close="1">完成</button></div>
      <div class="ims-quick-wrap">
        <div class="ims-quick">
          <button data-act="bookmarks">书签列表</button>
          <button data-act="search">书内搜索</button>
          <button data-act="immersive">沉浸阅读</button>
          <button data-act="settings">高级设置</button>
          <button data-act="help">使用帮助</button>
          <button data-act="ttsSleep">朗读定时：关</button>
          <button data-act="shelf">返回书架</button>
        </div>
      </div>
      <div class="ims-more-turn" id="inkMMoreTurn">
        <div class="ims-more-turn-label">翻页模式</div>
        <div class="ims-seg" data-mirror="turnModeOptions">${TURN_MODES.map(([v, label]) =>
          `<button data-val="${v}">${label}</button>`).join('')}</div>
      </div>
      <div class="ims-body">
        ${sec('翻页模式')}
          <div class="ims-seg" data-mirror="turnModeOptions">${TURN_MODES.map(([v, label]) =>
            `<button data-val="${v}">${label}</button>`).join('')}</div>
        </section>
        ${sec('字号', '<span class="ims-val" id="inkMFontVal">18px</span>')}
          <div class="ims-font-row">
            <button class="ims-step" data-act="fontDown">A−</button>
            <input class="ims-range" id="inkMFontRange" type="range" min="12" max="36" step="1" aria-label="字号" />
            <button class="ims-step" data-act="fontUp">A+</button>
          </div>
          <div class="ims-presets" id="inkMFontPresets">${FONT_PRESETS.map(([label, v]) =>
            `<button data-font-preset="${v}">${label}<small>${v}px</small></button>`).join('')}</div>
          <div class="ims-sample" id="inkMSample">字里行间，自有天地</div>
        </section>
        ${sec('行距', '<span class="ims-val" id="inkMLineVal">1.85</span>')}
          <input class="ims-range" id="inkMLineRange" type="range" min="1.3" max="2.6" step="0.05" aria-label="行距" />
        </section>
        ${sec('段距', '<span class="ims-val" id="inkMParaVal">0.9em</span>')}
          <input class="ims-range" id="inkMParaRange" type="range" min="0" max="2.5" step="0.1" aria-label="段距" />
        </section>
        ${sec('亮度', '<span class="ims-val" id="inkMBrightVal">100%</span>')}
          <input class="ims-range" id="inkMBrightRange" type="range" min="60" max="120" step="5" aria-label="亮度" />
        </section>
        ${sec('阅读背景')}
          <div class="ims-themes">${THEMES.map(([v, name, color]) =>
            `<button class="ims-theme" data-theme="${v}" title="${name}"><span class="ims-swatch" style="background:${color}"></span><span>${name}</span></button>`).join('')}</div>
        </section>
        ${sec('自定义书页底色')}
          <div class="ims-custom-bg">
            <div class="ims-bg-row">${BG_PRESETS.map(c =>
              `<button class="ims-bg" data-bg="${c}" style="background:${c}" aria-label="底色 ${c}"></button>`).join('')}
              <label class="ims-bg-picker"><input type="color" id="inkMBgColor" value="#fbf6ec" /><span>自选</span></label>
            </div>
            <button class="ims-bg-clear" data-act="clearBg">恢复主题底色</button>
          </div>
        </section>
        ${SEGMENTS.map(([id, title, opts]) => {
          const isFont = id === 'fontFamilyOptions';
          return `${sec(title)}${isFont ? '<div class="ims-hint">点按字样即可切换，正文与上方预览同步</div>' : ''}<div class="ims-seg${isFont ? ' ims-fonts' : ''}" data-mirror="${id}">${opts.map(([v, label], i) =>
            `<button data-val="${v}"${isFont ? ` style="font-family:var(${FONTS[i][2]})"` : ''}>${isFont ? `<b>${label}</b><span>字里行间</span>` : label}</button>`).join('')}</div></section>`;
        }).join('')}
      </div>
    </div>`;
  document.body.appendChild(sheet);
  return sheet;
}

function buildBar() {
  const bar = document.createElement('div');
  bar.id = 'inkMBar';
  bar.className = 'ink-m-bar';
  bar.innerHTML = `
    <div class="imb-progress">
      <span class="imb-pos" id="inkMPos">—</span>
      <div class="imb-track-slot" id="inkMTrackSlot"></div>
      <span class="imb-pct" id="inkMPct">0%</span>
    </div>
    <div class="imb-actions">
      ${[['toc', '目录'], ['bookmark', '加书签'], ['style', '版式'], ['tts', '朗读'], ['more', '更多']].map(([k, label]) =>
        `<button class="imb-btn" data-bar="${k}">${ICON[k]}<span>${label}</span></button>`).join('')}
    </div>`;
  $('readerView').appendChild(bar);

  const pill = document.createElement('button');
  pill.id = 'inkMShow';
  pill.className = 'ink-m-show';
  pill.textContent = '显示工具栏';
  $('readerView').appendChild(pill);
  return bar;
}

function buildTitle() {
  const title = document.createElement('div');
  title.className = 'ink-m-title';
  title.innerHTML = '<span class="ink-m-title-name"></span><span class="ink-m-title-ch"></span>';
  document.querySelector('.reader-toolbar')?.appendChild(title);
  return title;
}

function buildDrawerHead() {
  const drawer = $('sideDrawer');
  if (!drawer || drawer.querySelector('.ink-m-page-head')) return;
  const head = document.createElement('div');
  head.className = 'ink-m-page-head';
  head.innerHTML = `<button class="ink-m-back" aria-label="返回阅读">${svg('M15 18l-6-6 6-6')}</button><strong>目录</strong><span class="ink-m-head-tail"></span>`;
  head.querySelector('button').addEventListener('click', () => window.inkReader?.closeDrawer?.());
  drawer.insertBefore(head, drawer.firstChild);
}

const bar = buildBar();
const sheet = buildSheet();
const title = buildTitle();
buildDrawerHead();
root.classList.add('ink-mobile-ui');

// ---------- 版式面板：与桌面设置控件双向同步 ----------
const MIRROR_RANGES = [
  ['inkMFontRange', 'fontSizeRange', 'inkMFontVal', v => `${v}px`],
  ['inkMLineRange', 'lineHeightRange', 'inkMLineVal', v => Number(v).toFixed(2)],
  ['inkMParaRange', 'paraSpacingRange', 'inkMParaVal', v => `${v}em`],
  ['inkMBrightRange', 'brightnessRange', 'inkMBrightVal', v => `${v}%`]
];

function setDesktopRange(id, value) {
  const el = $(id);
  if (!el) return;
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

function syncSheet() {
  for (const [mine, desktop, label, fmt] of MIRROR_RANGES) {
    const v = $(desktop)?.value;
    if (v === undefined) continue;
    if ($(mine) && $(mine).value !== String(v)) $(mine).value = v;
    if ($(label)) $(label).textContent = fmt(v);
  }
  const fs = Number($('fontSizeRange')?.value || 18);
  const family = document.querySelector('#fontFamilyOptions button.active')?.dataset.val || 'serif';
  const sample = $('inkMSample');
  if (sample) {
    sample.style.fontFamily = `var(${FONTS.find(f => f[0] === family)?.[2] || '--font-serif'})`;
    sample.style.fontSize = `${Math.min(fs + 2, 38)}px`;
    sample.style.background = 'var(--reader-bg)';
    sample.style.color = 'var(--text)';
  }
  sheet.querySelectorAll('[data-font-preset]').forEach(b =>
    b.classList.toggle('active', Number(b.dataset.fontPreset) === fs));
  for (const seg of sheet.querySelectorAll('.ims-seg')) {
    if (seg.dataset.mirror === 'turnModeOptions') {
      const activeMode = window.inkReader?.getTurnMode
        ? window.inkReader.getTurnMode()
        : (document.querySelector('#turnModeOptions button.active')?.dataset.val || 'flip');
      seg.querySelectorAll('button').forEach(b => b.classList.toggle('active', b.dataset.val === activeMode));
      continue;
    }
    const mirror = document.getElementById(seg.dataset.mirror);
    if (!mirror) continue;
    const active = mirror.querySelector('button.active')?.dataset.val;
    seg.querySelectorAll('button').forEach(b => b.classList.toggle('active', b.dataset.val === active));
  }
  sheet.querySelectorAll('.ims-theme').forEach(b =>
    b.classList.toggle('active', b.dataset.theme === (root.dataset.theme || 'light')));
  const custom = root.classList.contains('custom-bg') ? ($('customBgInput')?.value || '') : '';
  const picker = $('inkMBgColor');
  if (picker && custom) picker.value = custom;
  sheet.querySelectorAll('.ims-bg').forEach(b =>
    b.classList.toggle('active', Boolean(custom) && b.dataset.bg.toLowerCase() === custom.toLowerCase()));
}

function openSheet(force, mode = 'style') {
  const open = force === undefined ? sheet.hidden : force;
  if (open) {
    sheet.dataset.mode = mode;
    const heading = sheet.querySelector('.ims-head strong');
    if (heading) heading.textContent = mode === 'more' ? '更多' : '阅读版式';
  }
  sheet.hidden = !open;
  // 面板打开时藏起顶栏/底栏，半透明遮罩下不再有控件隐约透出
  root.classList.toggle('ink-sheet-open', open && narrow());
  if (open) {
    syncSheet();
    // 同时只保留一个面板，避免与目录/设置抽屉叠在一起
    if (window.inkReader?.closeDrawer) window.inkReader.closeDrawer();
    if (window.inkReader?.toggleSettings) window.inkReader.toggleSettings(false);
  }
}

function applyCustomBg(color) {
  const ci = $('customBgInput');
  if (ci) { ci.value = color; ci.dispatchEvent(new Event('input', { bubbles: true })); }
  setTimeout(syncSheet, 30);
}

let ttsSleepTimer = null;
let ttsSleepChoice = 0;
function cycleTtsSleep() {
  const choices = [0, 15, 30, 60];
  ttsSleepChoice = choices[(choices.indexOf(ttsSleepChoice) + 1) % choices.length];
  clearTimeout(ttsSleepTimer);
  ttsSleepTimer = null;
  const btn = sheet.querySelector('[data-act="ttsSleep"]');
  if (ttsSleepChoice && btn) {
    btn.textContent = `朗读定时：${ttsSleepChoice} 分钟`;
    ttsSleepTimer = setTimeout(() => {
      window.inkReader?.stopTts?.();
      ttsSleepChoice = 0;
      if (btn) btn.textContent = '朗读定时：关';
      toast('朗读定时结束，已停止');
    }, ttsSleepChoice * 60000);
  } else if (btn) btn.textContent = '朗读定时：关';
}

sheet.addEventListener('click', (e) => {
  if (e.target.closest('[data-close]')) { openSheet(false); return; }
  const preset = e.target.closest('[data-font-preset]');
  if (preset) {
    setDesktopRange('fontSizeRange', preset.dataset.fontPreset);
    setTimeout(syncSheet, 30);
    return;
  }
  const bg = e.target.closest('[data-bg]');
  if (bg) { applyCustomBg(bg.dataset.bg); return; }
  const step = e.target.closest('[data-act]');
  if (step) {
    const act = step.dataset.act;
    if (act === 'fontDown' || act === 'fontUp') {
      $(act === 'fontDown' ? 'fontDownBtn' : 'fontUpBtn')?.click();
      setTimeout(() => { syncSheet(); toast(`字号 ${$('fontSizeRange')?.value || ''}px`); }, 30);
    } else if (act === 'bookmarks') {
      openSheet(false);
      window.inkReader?.toggleDrawer?.('bookmarks');
      return;
    } else if (act === 'ttsSleep') {
      cycleTtsSleep();
      return;
    } else if (act === 'help') {
      $('helpModal').hidden = false;
      openSheet(false);
    } else if (act === 'clearBg') {
      $('clearCustomBgBtn')?.click();
      setTimeout(syncSheet, 30);
    } else {
      const map = {
        search: 'searchInBookBtn', immersive: 'fullscreenBtn',
        settings: 'settingsBtn', shelf: 'backToShelfBtn'
      };
      if (map[act]) $(map[act])?.click();
      openSheet(false);
    }
    return;
  }
  const theme = e.target.closest('.ims-theme');
  if (theme) {
    document.querySelector(`#themeOptions .theme-chip[data-theme-val="${theme.dataset.theme}"]`)?.click();
    setTimeout(syncSheet, 30);
    return;
  }
  const seg = e.target.closest('.ims-seg button');
  if (seg) {
    const mirrorId = seg.closest('.ims-seg').dataset.mirror;
    if (mirrorId === 'turnModeOptions' && window.inkReader?.setTurnMode) {
      window.inkReader.setTurnMode(seg.dataset.val);
      setTimeout(syncSheet, 30);
      return;
    }
    const mirror = document.getElementById(mirrorId);
    mirror?.querySelector(`button[data-val="${seg.dataset.val}"]`)?.click();
    setTimeout(syncSheet, 30);
  }
});

for (const [mine, desktop, label, fmt] of MIRROR_RANGES) {
  $(mine)?.addEventListener('input', (e) => {
    setDesktopRange(desktop, e.target.value);
    $(label) && ($(label).textContent = fmt(e.target.value));
    const sample = $('inkMSample');
    if (sample && mine === 'inkMFontRange') sample.style.fontSize = `${Math.min(Number(e.target.value) + 2, 38)}px`;
  });
}
$('inkMBgColor')?.addEventListener('input', (e) => applyCustomBg(e.target.value));

// 桌面设置被其它入口改动时（快捷键、设置抽屉）同步面板
const watchTargets = ['fontSizeVal', 'lineHeightVal', 'paraSpacingVal', 'brightnessVal', 'chapterIndicator'];
const mo = new MutationObserver(() => { if (!sheet.hidden) syncSheet(); });
for (const id of watchTargets) {
  const el = $(id);
  if (el) mo.observe(el, { childList: true, characterData: true, subtree: true });
}

// 下拉关闭手势
let handleStart = null;
sheet.querySelector('.ims-handle')?.addEventListener('touchstart', (e) => { handleStart = e.touches[0]?.clientY ?? null; }, { passive: true });
sheet.querySelector('.ims-handle')?.addEventListener('touchmove', (e) => {
  if (handleStart === null) return;
  if ((e.touches[0]?.clientY ?? 0) - handleStart > 55) { handleStart = null; openSheet(false); }
}, { passive: true });
window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !sheet.hidden) openSheet(false); });

// ---------- 底部操作栏 ----------
bar.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-bar]');
  if (!btn) return;
  const act = btn.dataset.bar;
  if (act === 'style') { openSheet(true, 'style'); return; }
  if (act === 'more') { openSheet(true, 'more'); return; }
  const map = { toc: 'tocBtn', tts: 'ttsBtn' };
  if (act === 'bookmark') {
    // 主操作直接给当前位置加书签；书签列表放到「更多」里，避免同名按钮做两件事。
    $('bookmarkBtn')?.click();
    return;
  }
  if (map[act]) $(map[act])?.click();
});

// ---------- 顶部标题 / 进度 / 沉浸切换 ----------
function syncTitle() {
  const name = $('readerBookTitle')?.textContent || '';
  const ch = $('readerChapterTitle')?.textContent || '';
  const n = title.querySelector('.ink-m-title-name');
  const c = title.querySelector('.ink-m-title-ch');
  if (n) n.textContent = name;
  if (c) c.textContent = ch;
}
new MutationObserver(syncTitle).observe($('readerTitleWrap') || document.body,
  { childList: true, characterData: true, subtree: true });

function syncProgress() {
  const pos = $('inkMPos'), pct = $('inkMPct');
  if (pct) pct.textContent = $('statusRight')?.textContent || '0%';
  if (pos) {
    const page = $('chapterIndicator')?.textContent?.trim();
    pos.textContent = page || ($('statusLeft')?.textContent || '').slice(0, 14) || '阅读中';
  }
  bar.querySelectorAll('.imb-btn[data-bar="tts"]').forEach(b =>
    b.classList.toggle('active', Boolean($('ttsBtn')?.classList.contains('active'))));
  const head = document.querySelector('.ink-m-page-head strong');
  if (head) head.textContent = ({ toc: '目录', bookmarks: '书签', notes: '笔记', search: '搜索' })[$('sideDrawer')?.dataset.activeTab] || '目录';
  syncActions();
}

// 手机底栏按当前内容的阅读能力生成：PDF/漫画不展示字体版式与朗读；
// 漫画的「更多」不再出现书内搜索与文字阅读设置。
function syncActions() {
  const type = window.inkReader?.type;
  if (!type) return;
  const reflow = type === 'reflowable';
  const pdf = type === 'pdf';
  bar.querySelector('[data-bar="style"]').hidden = !reflow;
  bar.querySelector('[data-bar="tts"]').hidden = !reflow;
  const quick = (act) => sheet.querySelector(`.ims-quick [data-act="${act}"]`);
  if (quick('search')) quick('search').hidden = type === 'comic';
  if (quick('settings')) quick('settings').hidden = pdf;
  syncSettingsGroups(type);
}
window.__inkSyncActions = syncActions;

// 全屏「高级设置」只保留版式面板没覆盖的能力，避免手机上两处出现同一组滑块。
const SETTING_NAMES = new Map();
for (const group of document.querySelectorAll('#settingsDrawer .settings-body > .setting-group')) {
  const label = group.querySelector(':scope > label');
  const name = String(label?.firstChild?.textContent || '').trim();
  if (name) SETTING_NAMES.set(name, group);
}
function syncSettingsGroups(type) {
  const keep = type === 'comic'
    ? new Set(['漫画翻页方向'])
    : new Set(['朗读语速', '自动切换主题', '自定义字体']);
  for (const [name, group] of SETTING_NAMES) group.hidden = !keep.has(name);
}

const pmo = new MutationObserver(syncProgress);
for (const id of ['statusRight', 'statusLeft', 'chapterIndicator']) {
  const el = $(id);
  if (el) pmo.observe(el, { childList: true, characterData: true, subtree: true });
}
setInterval(syncProgress, 900);

let chromeHidden = false;
function setChrome(hidden) {
  chromeHidden = hidden;
  root.classList.toggle('ink-chrome-hidden', hidden);
  // 工具栏收起后阅读区高度变化，按新高度重新分页（保持当前阅读比例）
  setTimeout(() => window.inkReader?.scheduleStageRelayout?.(0), 60);
}
$('inkMShow')?.addEventListener('click', () => setChrome(false));

// 正文正中间轻点：隐藏 / 显示工具栏（正好落在桌面版翻页的「书脊死区」内，不会误触翻页）
$('chapterViewport')?.addEventListener('click', (e) => {
  if (!narrow() || document.body.classList.contains('immersive')) return;
  if (window.inkReader?._crossPageSelect) return;
  if (e.target.closest('a, button, .selection-toolbar, mark[data-hid]')) return;
  // 抽屉占了窄屏大半宽度：此时点正文先收起抽屉，不翻页
  const drawer = $('sideDrawer');
  if (drawer && !drawer.hidden) {
    e.stopPropagation(); e.preventDefault();
    window.inkReader?.closeDrawer?.();
    return;
  }
  const r = e.currentTarget.getBoundingClientRect();
  // 中间约 36% 都是菜单区，左右各约 32% 翻页；不再要求手指精确命中屏幕中线 ±24px。
  if (Math.abs(e.clientX - (r.left + r.width / 2)) > Math.max(52, r.width * 0.18)) return;
  if (window.getSelection()?.toString().trim()) return;
  e.stopPropagation();
  e.preventDefault();
  if (!sheet.hidden) { openSheet(false); return; }
  setChrome(!chromeHidden);
}, true);

// PDF / 漫画使用同一套三段式手势：中间显隐工具栏，两侧交给原有的翻页逻辑。
$('readerStage')?.addEventListener('click', (e) => {
  if (!narrow() || document.body.classList.contains('immersive')) return;
  if (window.inkReader?._crossPageSelect) return;
  if (e.target.closest('button, input, select, textarea, a, mark[data-hid], .selection-toolbar, .highlight-popover, .footnote-popover, .dict-popover, .reader-toolbar, .pdf-toolbar, .comic-toolbar, .chapter-nav, .reader-statusbar, .pager-arrow, #sideDrawer, #settingsDrawer, #pageTurnLayer')) return;
  const surface = e.target.closest('#pdfScroll, #comicStage');
  if (!surface) return;
  const r = surface.getBoundingClientRect();
  if (Math.abs(e.clientX - (r.left + r.width / 2)) > Math.max(52, r.width * 0.18)) return;
  if (window.inkReader?._turning || performance.now() < (window.inkReader?._suppressStageClickUntil || 0)) return;
  e.stopPropagation();
  e.preventDefault();
  if (!sheet.hidden) { openSheet(false); return; }
  setChrome(!chromeHidden);
}, true);

// ---------- 导入：桌面弹窗在窄屏换成贴底面板 + 两个大按钮 ----------
function buildImportSheet() {
  const host = $('inkImportActions');
  if (!host || host.dataset.built === '1') return;
  const native = Boolean(window.Capacitor?.isNativePlatform?.());
  const formats = ['EPUB', 'PDF', 'MOBI', 'AZW3', 'TXT', 'FB2', 'CBZ', 'CBR', 'MD', 'HTML'];
  host.dataset.built = '1';
  host.innerHTML = `
    <button type="button" class="ink-import-big primary" data-ii="files">
      <span class="ii-icon">${svg('M12 16V4m0 0L7 9m5-5 5 5M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3', 20)}</span>
      <span class="ii-text"><strong>选择文件</strong><small>可一次选多本</small></span>
    </button>
    ${native ? `<button type="button" class="ink-import-big" data-ii="folder">
      <span class="ii-icon">${svg('M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z', 20)}</span>
      <span class="ii-text"><strong>选择文件夹</strong><small>自动扫描整个文件夹（含子目录）</small></span>
    </button>` : ''}
    <div class="ink-import-formats">${formats.map(f => `<span>${f}</span>`).join('')}</div>`;
  host.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-ii]');
    if (!btn) return;
    if (btn.dataset.ii === 'files') $('fileInput')?.click();
    else $('dirImportBtn')?.click();
  });
}

// ---------- 窄屏文案：去掉「拖放到窗口中」这类桌面专属说法 ----------
function applyMobileCopy(n) {
  const p = document.querySelector('#emptyState p');
  if (p) {
    if (p.dataset.inkDesktop === undefined) p.dataset.inkDesktop = p.textContent;
    p.textContent = n ? '点击「选择文件导入」，从手机里挑一本电子书开始阅读' : p.dataset.inkDesktop;
  }
}

// ---------- 书架减负：次要图标收进「⋯」，格式筛选与工具收进折叠区 ----------
let shelfBuilt = false;
const shelfMoves = [];
const rememberMove = (el) => shelfMoves.push({ el, parent: el.parentElement, next: el.nextSibling });

function buildShelfControls() {
  if (shelfBuilt) return;
  const actions = document.querySelector('.topbar-actions');
  const toolbar = document.querySelector('.shelf-toolbar');
  const right = document.querySelector('.toolbar-right');
  if (!actions || !toolbar || !right) return;
  shelfBuilt = true;

  const overflow = document.createElement('div');
  overflow.className = 'ink-m-overflow';
  overflow.innerHTML = '<button class="ink-m-overflow-btn" aria-label="更多工具">···</button><div class="ink-m-overflow-panel" hidden></div>';
  actions.appendChild(overflow);
  const panel = overflow.querySelector('.ink-m-overflow-panel');
  for (const [sel, label] of [['#statsBtn', '阅读统计'], ['#themeQuickBtn', '切换主题'], ['.shelf-theme-anchor', '书架外观']]) {
    const el = document.querySelector(sel);
    if (!el) continue;
    rememberMove(el);
    (el.matches('button') ? el : el.querySelector('button'))?.setAttribute('data-ink-label', label);
    panel.appendChild(el);
  }
  // 书架外观面板改为挂到 body，避免溢出菜单关闭时把它一起藏掉
  const themePanel = $('shelfThemePanel');
  if (themePanel) { rememberMove(themePanel); document.body.appendChild(themePanel); }
  overflow.querySelector('button').addEventListener('click', (e) => { e.stopPropagation(); panel.hidden = !panel.hidden; });
  document.addEventListener('click', (e) => { if (!panel.hidden && !overflow.contains(e.target)) panel.hidden = true; });
  const helpEntry = document.createElement('button');
  helpEntry.className = 'ink-m-help-entry';
  helpEntry.textContent = '使用帮助';
  helpEntry.addEventListener('click', () => { $('helpModal').hidden = false; });
  panel.appendChild(helpEntry);
  panel.addEventListener('click', (e) => { if (e.target.closest('button')) panel.hidden = true; });

  const toolsBtn = document.createElement('button');
  toolsBtn.className = 'ink-m-tools-btn';
  toolsBtn.innerHTML = '筛选与工具';
  const toolsPanel = document.createElement('div');
  toolsPanel.className = 'ink-m-tool-panel';
  toolsPanel.hidden = true;
  const formats = $('formatFilters');
  if (formats) { rememberMove(formats); toolsPanel.appendChild(formats); }
  rememberMove(right);
  toolsPanel.appendChild(right);
  toolbar.appendChild(toolsBtn);
  toolbar.appendChild(toolsPanel);
  toolsBtn.addEventListener('click', () => {
    toolsPanel.hidden = !toolsPanel.hidden;
    toolsBtn.classList.toggle('active', !toolsPanel.hidden);
  });
}

function restoreShelfControls() {
  for (const m of shelfMoves.slice().reverse()) {
    if (m.el.parentElement !== m.parent) m.parent.insertBefore(m.el, m.next);
  }
  shelfMoves.length = 0;
  document.querySelectorAll('.ink-m-overflow, .ink-m-tools-btn, .ink-m-tool-panel').forEach(e => e.remove());
  shelfBuilt = false;
}

// 屏幕变宽（平板/折叠屏展开）时把进度条放回桌面状态栏
function applyMode() {
  const n = narrow();
  const track = $('progressTrack');
  if (n && track && track.parentElement?.id !== 'inkMTrackSlot') $('inkMTrackSlot').appendChild(track);
  else if (!n && track && track.parentElement?.id === 'inkMTrackSlot') {
    // 恢复桌面状态栏原始顺序：statusLeft / statusTime / progressTrack / statusRight
    $('statusRight')?.parentElement?.insertBefore(track, $('statusRight'));
  }
  // 手机不需要用户理解“适高/适宽”：竖屏默认按宽度铺满并可纵向滚动，
  // 放大看细节交给双击灯箱/双指手势；桌面端仍保留原来的选择器。
  const fit = $('comicFitSelect');
  if (n && fit) {
    fit.classList.add('ink-m-fit');
    $('comicStage')?.classList.add('fit-width');
  } else if (!n && fit) {
    fit.classList.remove('ink-m-fit');
    $('comicStage')?.classList.toggle('fit-width', fit.value === 'width');
  }
  if (!n) { openSheet(false); setChrome(false); restoreShelfControls(); }
  else { buildShelfControls(); buildImportSheet(); syncTitle(); syncProgress(); }
  applyMobileCopy(n);
  const ia = $('inkImportActions');
  if (ia) ia.hidden = !n || Boolean(window.__inkImportBusy);
}
window.addEventListener('resize', applyMode);
applyMode();

// ---------- Android 系统返回键（MainActivity 把返回事件转发到这里） ----------
window.__inkAndroidBack = () => {
  if (!sheet.hidden) { openSheet(false); return true; }
  if (chromeHidden) { setChrome(false); return true; }
  const popovers = ['selectionToolbar', 'highlightPopover', 'footnotePopover', 'dictPopover'];
  if (!$('selectionToolbar').hidden) { $('selectionToolbar').hidden = true; return true; }
  if (!$('highlightPopover').hidden) { window.inkReader?.closeHighlightPopover?.(); $('highlightPopover').hidden = true; return true; }
  if (!$('footnotePopover').hidden) { window.inkReader?.closeFootnote?.(); $('footnotePopover').hidden = true; return true; }
  if (!$('dictPopover').hidden) { window.inkReader?.closeDictPopover?.(); $('dictPopover').hidden = true; return true; }
  const modals = [...document.querySelectorAll('.modal-overlay')].filter(el => !el.hidden);
  if (modals.length) {
    const top = modals[modals.length - 1];
    // 返回键与各弹窗自己的关闭按钮共用清理逻辑，避免只藏 DOM、把编辑态或确认回调留在后台。
    const closers = {
      bookEditModal: 'editCloseBtn', statsModal: 'statsCloseBtn', dataModal: 'dataModalCloseBtn',
      confirmModal: 'confirmCancelBtn', noteModal: 'noteCancelBtn', helpModal: 'closeHelpBtn'
    };
    if (top.id === 'importModal') { window.__inkTryCloseImport?.(); return true; }
    if (closers[top.id] && $(closers[top.id])) $(closers[top.id]).click();
    else top.hidden = true;
    return true;
  }
  if (!$('sideDrawer').hidden) { window.inkReader?.closeDrawer?.(); return true; }
  if (!$('settingsDrawer').hidden) { window.inkReader?.toggleSettings?.(false); return true; }
  if (!$('globalSearchPanel').hidden) { $('globalSearchPanel').hidden = true; return true; }
  if (!$('readerView').hidden) { $('backToShelfBtn')?.click(); return true; }
  try { getNative()?.exitApp?.(); } catch { /* ignore */ }
  return false;
};
