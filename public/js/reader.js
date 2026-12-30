import { api } from './api.js';
import { openPdf, renderPdfPage, fitWidthScale } from './pdf-engine.js';

const $ = (id) => document.getElementById(id);
const COMPACT_LAYOUT_QUERY = '(max-width: 900px), (hover: none) and (pointer: coarse) and (max-width: 1200px)';
const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
// 正文字体族：设置值与 CSS 变量的映射（桌面 / 手机共用）
export const FONT_VARS = {
  serif: '--font-serif', sans: '--font-sans', kai: '--font-kai',
  fangsong: '--font-fangsong', rounded: '--font-rounded', ming: '--font-ming', custom: '--font-custom'
};
export const readerFontValue = (family) => `var(${FONT_VARS[family] || '--font-serif'})`;
// 标注（高亮 / 下划线 / 波浪线 / 删除线）与笔记：颜色、样式、标签等公共定义
const HL_COLORS = ['yellow', 'green', 'pink', 'blue', 'purple', 'orange'];
const HL_COLOR_LABELS = { yellow: '黄', green: '绿', pink: '粉', blue: '蓝', purple: '紫', orange: '橙' };
const HL_STYLES = ['highlight', 'underline', 'wavy', 'strike'];
const HL_STYLE_LABELS = { highlight: '高亮', underline: '下划线', wavy: '波浪线', strike: '删除线' };
const HL_TAG_LIMIT = 6;
const HL_TAG_MAXLEN = 12;
function hlStyleOf(h) { return HL_STYLES.includes(h?.style) ? h.style : 'highlight'; }
function hlColorOf(h) { return HL_COLORS.includes(h?.color) ? h.color : 'yellow'; }
function hlTagsOf(h) { return Array.isArray(h?.tags) ? h.tags.filter((t) => typeof t === 'string' && t.trim()) : []; }
function cleanTag(raw, maxLen = HL_TAG_MAXLEN) {
  return String(raw || '').replace(/^[#＃\s]+/, '').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}
function formatNoteTime(iso) {
  const d = iso ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const hhmm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  if (d.toDateString() === now.toDateString()) return `今天 ${hhmm}`;
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return `昨天 ${hhmm}`;
  if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1}月${d.getDate()}日`;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function cssEsc(s) {
  try { return (window.CSS && typeof CSS.escape === 'function') ? CSS.escape(String(s)) : String(s).replace(/["\\]/g, '\\$&'); }
  catch { return String(s); }
}

export class Reader {
  constructor(bookId, ctx) {
    this.bookId = bookId;
    this.ctx = ctx; // { getSettings, applySettings, toast }
    this.book = null;
    this.settings = ctx.getSettings();
    this.type = null;
    this.chapterIndex = 0;
    this.spineIndex = 0;
    this.scrollRatio = 0;
    this.page = 1;
    this.zoom = 1.2;
    this._pdfFit = true;   // 自动适配窗口；用户手动缩放后置 false，避免被适配值再次压回去
    this.rotation = 0;
    this.pdfDoc = null;
    this._pdfPrefs = null;
    this.pdfRendering = false;
    this.paginatedPage = 0;
    this.paginatedTotal = 1;
    this._bookPageCounts = null;
    this._bookPagesToken = 0;
    this._bookPagesTimer = null;
    this.columnCount = 1;
    this.ttsActive = false;
    this.saveTimer = null;
    this.selectionRange = null;
    this.selectionText = '';
    this.selectionAnchor = null;
    this._hlFlashTimer = null;
    this.editingHighlightId = null;
    this.popoverHighlightId = null;
    // 删除撤销栈在 deletedStack 中维护（见 _pushDeleted / undoDelete）
    this.notesOnlyWithNote = false;
    this.autoScroll = false;
    this.autoScrollRaf = null;
    this.lastSearchQuery = '';
    this.sessionStart = Date.now();
    this.readingSeconds = 0;
    this.boundKeys = this.onKeyDown.bind(this);
    this.boundResize = () => this.scheduleStageRelayout();
    this.boundVisibility = () => { if (document.visibilityState === 'hidden') this.flushProgress(); };
    this.boundPageHide = () => { this.flushProgress(); };
    this._turning = false;
    this._stageRo = null;
    this._suppressStageClickUntil = 0;
    this._drag = null;
    this._dragState = null;
    this._pdfClickTimer = null;
    this._comicClickTimer = null;
    // 位置历史（目录 / 搜索 / 脚注 / 书签跳转后可返回）与多步撤销栈
    this.navHistory = [];
    this.deletedStack = [];
    this._footnoteJump = null;
    // 笔记面板筛选 / 批量管理
    this.notesQuery = '';
    this.notesColor = 'all';
    this.notesStyle = 'all';
    this.notesTag = 'all';
    this.notesScope = 'all';
    this.notesExpanded = new Set();
    this.notesBatch = false;
    this.notesSelected = new Set();
    // 最近一次使用的标注样式 / 颜色，选区工具条下一次沿用
    this._markStyle = 'highlight';
    this._markColor = 'yellow';
    try {
      const ms = localStorage.getItem('inkreader-mark-style');
      const mc = localStorage.getItem('inkreader-mark-color');
      if (HL_STYLES.includes(ms)) this._markStyle = ms;
      if (HL_COLORS.includes(mc)) this._markColor = mc;
    } catch { /* 本地存储不可用时使用默认值 */ }
    // 笔记弹窗编辑态：标签、星标、标注样式 / 颜色
    this._noteTags = [];
    this._noteStar = false;
    this._noteStyle = 'highlight';
    this._noteColor = 'yellow';
    this._noteQuoteText = '';
    // 查词
    this._dictResult = null;
    this._dictQuery = '';
    this._dictTab = null;
    this._dictAnchor = null;
    this._dictSeq = 0;
    this._dictAudio = null;
    this._dictSpeaking = false;
    this._dictSourceText = '';
    // 灯箱
    this._lbState = null;
    this._lbPointers = new Map();
    // 章节内容缓存（预取前后章，章节切换与跨章桥接更快）
    this._chapterCache = new Map();
    // 快捷键录制
    this._shortcutCapture = null;
    // 统计秒数累计
    this._lastFlushAt = Date.now();
    this._pendingSeconds = 0;
  }

  // ---------- 位置历史 ----------
  _savePdfPrefs(patch) {
    this._pdfPrefs = { ...(this._pdfPrefs || {}), ...patch };
    try { localStorage.setItem(`inkreader.pdfPrefs.${this.bookId}`, JSON.stringify(this._pdfPrefs)); } catch { /* ignore */ }
  }
  _pdfTrim() {
    return typeof this._pdfPrefs?.trim === 'boolean' ? this._pdfPrefs.trim : Boolean(this.settings.pdfTrim);
  }
  _pdfCrop() {
    return this._pdfPrefs?.crop ?? this.settings.pdfManualCrop ?? null;
  }
  _pdfFlow() {
    return this._pdfPrefs?.flow || this.settings.pdfFlow || 'single';
  }
  _comicFlow() {
    return this.settings.comicFlow || 'single';
  }
  _pdfPageMode() {
    return this._pdfPrefs?.pageMode || this.settings.pageMode || 'spread';
  }
  getTurnMode() {
    if (!this.isPagedTurn()) return 'vscroll';
    return this.pageEffect;
  }
  setTurnMode(mode) {
    const valid = ['flip', 'slide', 'vscroll', 'fade', 'none'];
    const target = valid.includes(mode) ? mode : 'flip';
    this._cancelActiveTurnAnim?.();
    if (this.type === 'reflowable') {
      if (target === 'vscroll') {
        if (this.settings.viewMode === 'paginated') {
          this.scrollRatio = this.paginatedTotal > 1 ? this.paginatedPage / (this.paginatedTotal - 1) : 0;
        }
        this.ctx.saveSettings?.({ viewMode: 'scroll' });
        requestAnimationFrame(() => {
          const vp = $('chapterViewport');
          if (!vp) return;
          const max = Math.max(0, vp.scrollHeight - vp.clientHeight);
          vp.scrollTop = max * clamp(this.scrollRatio || 0, 0, 1);
          this._updateScrollChapterBar();
        });
      } else {
        const wasScroll = this.settings.viewMode !== 'paginated';
        if (wasScroll) {
          const vp = $('chapterViewport');
          if (vp) {
            const max = vp.scrollHeight - vp.clientHeight;
            this.scrollRatio = max > 0 ? clamp(vp.scrollTop / max, 0, 1) : 0;
          }
        }
        this.ctx.saveSettings?.({ viewMode: 'paginated', pageEffect: target });
        if (wasScroll) {
          this.paginatedPage = clamp(Math.round((this.scrollRatio || 0) * Math.max(0, this.paginatedTotal - 1)), 0, Math.max(0, this.paginatedTotal - 1));
          this.updatePagination();
        }
      }
    } else if (this.type === 'pdf') {
      if (target === 'vscroll') {
        this._savePdfPrefs({ flow: 'continuous' });
        this.ctx.saveSettings?.({ pdfFlow: 'continuous' });
        requestAnimationFrame(() => {
          const hit = $('pdfContinuous')?.querySelector(`[data-page="${this.page}"]`);
          if (hit) $('pdfScroll').scrollTop = Math.max(0, hit.offsetTop - 8);
        });
      } else {
        this._savePdfPrefs({ flow: 'single' });
        this.ctx.saveSettings?.({ pdfFlow: 'single', pageEffect: target });
      }
    } else if (this.type === 'comic') {
      if (target === 'vscroll') {
        this.ctx.saveSettings?.({ comicFlow: 'continuous' });
        requestAnimationFrame(() => {
          const hit = $('comicContinuous')?.querySelector(`[data-page="${this.page}"]`);
          if (hit) $('comicStage').scrollTop = Math.max(0, hit.offsetTop - 8);
        });
      } else {
        this.ctx.saveSettings?.({ comicFlow: 'single', pageEffect: target });
      }
    }
    this._syncTurnModeUI();
  }
  _syncTurnModeUI() {
    const mode = this.getTurnMode();
    const labels = { flip: '仿真', slide: '左右滑动', vscroll: '上下滑动', fade: '淡入', none: '无动画' };
    document.querySelectorAll('#turnModeOptions button').forEach(b =>
      b.classList.toggle('active', b.dataset.val === mode));
    document.querySelectorAll('#inkMSheet .ims-seg[data-mirror="turnModeOptions"] button').forEach(b =>
      b.classList.toggle('active', b.dataset.val === mode));
    const pdfTurnBtn = $('pdfTurnBtn');
    if (pdfTurnBtn) {
      pdfTurnBtn.textContent = labels[mode] || '仿真';
      pdfTurnBtn.classList.toggle('active', mode !== 'vscroll');
    }
    const pdfFlowBtn = $('pdfFlowBtn');
    if (pdfFlowBtn) pdfFlowBtn.classList.toggle('active', this._pdfFlow() === 'continuous');
  }
  getLocation() {
    if (this.type === 'reflowable') {
      return {
        kind: 'reflowable',
        chapterIndex: this.chapterIndex,
        scrollRatio: this.scrollRatio,
        page: this.paginatedPage,
        scrollTop: $('chapterViewport')?.scrollTop || 0,
        viewMode: this.settings.viewMode
      };
    }
    return { kind: 'page', page: this.page };
  }
  pushHistory() {
    if (!this.book) return;
    const loc = this.getLocation();
    const last = this.navHistory[this.navHistory.length - 1];
    if (last && JSON.stringify(last) === JSON.stringify(loc)) return;
    this.navHistory.push(loc);
    if (this.navHistory.length > 30) this.navHistory.shift();
    this.updateBackButton();
  }
  updateBackButton() {
    const btn = $('readerBackBtn');
    if (btn) btn.hidden = !this.navHistory.length;
  }
  async goBack() {
    const loc = this.navHistory.pop();
    this.updateBackButton();
    if (!loc) return;
    this.closeDrawer();
    this.closeFootnote();
    this.closeHighlightPopover();
    if (loc.kind === 'reflowable') {
      this.settings = this.ctx.getSettings();
      if (loc.chapterIndex === this.chapterIndex) {
        if (this.settings.viewMode === 'paginated') {
          this.paginatedPage = clamp(loc.page || 0, 0, Math.max(0, this.paginatedTotal - 1));
          this.updatePagination();
          this.scrollRatio = loc.scrollRatio || 0;
        } else {
          const vp = $('chapterViewport');
          vp.scrollTop = loc.scrollTop || 0;
          this.scrollRatio = loc.scrollRatio || 0;
        }
        this.scheduleSave();
      } else {
        await this.loadChapter(loc.chapterIndex, { scrollRatio: loc.scrollRatio || 0, page: loc.page });
      }
    } else {
      await this.goToPage(loc.page || 1);
    }
  }

  async open() {
    this.book = await api.get(`/api/books/${this.bookId}`);
    this.type = this.book.type;
    if (this.type === 'pdf') {
      try { this._pdfPrefs = JSON.parse(localStorage.getItem(`inkreader.pdfPrefs.${this.bookId}`) || '{}') || {}; }
      catch { this._pdfPrefs = {}; }
    }
    this.navHistory = [];
    this.deletedStack = [];
    this._chapterCache.clear();
    this._chapterPending?.clear();
    this._lastFlushAt = Date.now();
    this._pendingSeconds = 0;
    this.sessionStart = Date.now();
    this.readingSeconds = 0;
    this.closeFootnote();
    this.closeDictPopover();
    this.closeLightbox();
    $('shelfView').hidden = true;
    $('readerView').hidden = false;
    $('shelfSearchWrap').hidden = true;
    $('readerTitleWrap').hidden = false;
    $('readerBookTitle').textContent = this.book.title;
    $('importBtn').hidden = true;
    $('themeQuickBtn').hidden = true;

    const pos = this.book.position || {};
    this.chapterIndex = clamp(pos.chapterIndex || 0, 0, Math.max(0, this.book.chapters.length - 1));
    // 立刻写入当前章节标题，避免沿用上一本书（如 PDF 页码）的顶栏文字
    if (this.type === 'reflowable') {
      $('readerChapterTitle').textContent = this.book.chapters[this.chapterIndex]?.title || '';
      $('chapterIndicator').textContent = '';
    } else {
      $('readerChapterTitle').textContent = '';
    }
    this.spineIndex = pos.spineIndex ?? this.book.chapters[this.chapterIndex]?.spineIndex ?? 0;
    this.scrollRatio = pos.scrollRatio || 0;
    this.page = clamp(pos.page || 1, 1, this.book.pageCount || 1);
    this.zoom = pos.zoom || 1.2;
    $('viewModeGroup').hidden = this.type !== 'reflowable';
    $('comicDirGroup').hidden = this.type !== 'comic';
    $('ttsBtn').hidden = this.type !== 'reflowable';
    $('autoScrollBtn').hidden = this.type !== 'reflowable';
    $('fontQuickGroup').hidden = this.type !== 'reflowable';
    $('spreadToggleBtn').classList.toggle('active', this.settings.pageMode !== 'single' && this.settings.viewMode === 'paginated');

    this.bindEvents();
    this.renderDrawer();
    this.updateBackButton();
    this.closeFootnote();
    this.closeDictPopover();
    this.closeLightbox();
    // 窗口/抽屉/沉浸等任何导致阅读区宽度变化的场景都自动重排，避免版面停在旧宽度
    this.boundResize = () => this.scheduleStageRelayout();
    this.boundStageTransition = (e) => {
      if (e.target !== $('readerStage')) return;
      if (e.propertyName === 'margin-left' || e.propertyName === 'margin-right') this.scheduleStageRelayout(0);
    };
    window.addEventListener('keydown', this.boundKeys);
    window.addEventListener('resize', this.boundResize);
    document.addEventListener('visibilitychange', this.boundVisibility);
    window.addEventListener('pagehide', this.boundPageHide);
    $('readerStage').addEventListener('transitionend', this.boundStageTransition);
    if (window.ResizeObserver) {
      this._stageRo = new ResizeObserver(() => {
        if (!$('readerView').hidden) this.scheduleStageRelayout();
      });
      this._stageRo.observe($('readerStage'));
    }
    this.applySettings();

    if (this.type === 'reflowable') {
      $('reflowContainer').hidden = false;
      await this.loadChapter(this.chapterIndex, { scrollRatio: this.scrollRatio });
    } else if (this.type === 'pdf') {
      $('pdfContainer').hidden = false;
      await this.initPdf();
    } else if (this.type === 'comic') {
      $('comicContainer').hidden = false;
      await this.goToPage(this.page);
    }
  }

  async close() {
    this.cancelCrossPageSelection();
    this.stopTts();
    this.stopAutoScroll();
    document.body.classList.remove('immersive');
    clearTimeout(this.saveTimer);
    clearTimeout(this._stageRelayoutTimer);
    window.removeEventListener('keydown', this.boundKeys);
    window.removeEventListener('resize', this.boundResize);
    document.removeEventListener('visibilitychange', this.boundVisibility);
    window.removeEventListener('pagehide', this.boundPageHide);
    $('readerStage').removeEventListener('transitionend', this.boundStageTransition);
    this._cancelActiveTurnAnim?.();
    clearTimeout(this._pdfPreRenderTimer);
    this._pdfBitmapCache?.clear();
    if (this._stageRo) { this._stageRo.disconnect(); this._stageRo = null; }
    if (this._pdfContObserver) { this._pdfContObserver.disconnect(); this._pdfContObserver = null; }
    if (this._pdfContScroll) { $('pdfScroll')?.removeEventListener('scroll', this._pdfContScroll); this._pdfContScroll = null; }
    this._pdfContActive = false;
    if (this._comicContScroll) { $('comicStage')?.removeEventListener('scroll', this._comicContScroll); this._comicContScroll = null; }
    this._comicContActive = false;
    if (this._boundScrollPullStart) {
      const vp = $('chapterViewport');
      vp?.removeEventListener('touchstart', this._boundScrollPullStart);
      vp?.removeEventListener('touchend', this._boundScrollPullEnd);
    }
    if ($('scrollChapterBar')) $('scrollChapterBar').hidden = true;
    if (this.boundDocDismiss) document.removeEventListener('mousedown', this.boundDocDismiss, true);
    if (this.boundUtilityDismiss) document.removeEventListener('mousedown', this.boundUtilityDismiss, true);
    if (this.selectionHandler) document.removeEventListener('mouseup', this.selectionHandler);
    if (this.boundSelectionEdgeMove) document.removeEventListener('mousemove', this.boundSelectionEdgeMove, true);
    if (this.boundSelectionEdgeDown) document.removeEventListener('mousedown', this.boundSelectionEdgeDown, true);
    if (this.boundSelectionEdgeEnd) document.removeEventListener('mouseup', this.boundSelectionEdgeEnd);
    clearTimeout(this._crossPageEdgeTimer);
    this._crossPageEdgeTimer = null;
    this._crossPageHoverDir = 0;
    if (this.boundPopoverDismiss) document.removeEventListener('mousedown', this.boundPopoverDismiss);
    if (this.boundScroll) $('chapterViewport').removeEventListener('scroll', this.boundScroll);
    if (this.boundWheel) {
      $('chapterViewport').removeEventListener('wheel', this.boundWheel);
      $('pdfScroll').removeEventListener('wheel', this.boundWheel);
      $('comicStage').removeEventListener('wheel', this.boundWheel);
    }
    if (this.boundTouchMove) {
      document.querySelectorAll('#pdfScroll, #comicStage, #imageLightbox').forEach(el => el.removeEventListener('touchmove', this.boundTouchMove));
    }
    if (this._scrollSaveTimer) clearTimeout(this._scrollSaveTimer);
    clearTimeout(this._pdfClickTimer);
    clearTimeout(this._comicClickTimer);
    this.closeLightbox();
    this.closeFootnote();
    this.closeDictPopover();
    $('readerBackBtn').hidden = true;
    $('helpModal').hidden = true;
    this.readingSeconds += Math.round((Date.now() - this.sessionStart) / 1000);
    await this.flushProgress();
    if (this.pdfDoc) {
      try { this.pdfDoc.destroy?.()?.catch?.(() => {}); } catch { /* 忽略清理异常 */ }
      this.pdfDoc = null;
    }
    $('sideDrawer').hidden = true;
    $('settingsDrawer').hidden = true;
    $('readerView').classList.remove('drawer-left-open', 'drawer-right-open');
    $('immersiveExitZone').hidden = true;
    $('selectionToolbar').hidden = true;
    $('highlightPopover').hidden = true;
    $('confirmModal').hidden = true;
    $('noteModal').hidden = true;
    $('reflowContainer').hidden = true;
    $('pdfContainer').hidden = true;
    $('comicContainer').hidden = true;
    $('readerView').hidden = true;
    $('shelfView').hidden = false;
    $('shelfSearchWrap').hidden = false;
    $('readerTitleWrap').hidden = true;
    $('importBtn').hidden = false;
    $('themeQuickBtn').hidden = false;
    this.ctx.onExit?.();
  }

  isSpread() {
    const mode = this.type === 'pdf' ? this._pdfPageMode() : this.settings.pageMode;
    return mode === 'spread' && window.innerWidth >= 900 && !window.matchMedia?.(COMPACT_LAYOUT_QUERY).matches
      && !(this.type === 'pdf' && this._pdfFlow() === 'continuous')
      && !(this.type === 'comic' && this._comicFlow() === 'continuous');
  }
  applySettings() {
    this.settings = this.ctx.getSettings();
    const s = this.settings;
    const root = document.documentElement.style;
    const spread = this.isSpread();
    const vp = $('chapterViewport');
    vp.classList.toggle('paginated', s.viewMode === 'paginated');
    vp.classList.toggle('spread', s.viewMode === 'paginated' && spread);
    if (s.viewMode !== 'paginated') $('chapterContent').style.transform = '';
    root.setProperty('--content-width', `${s.contentWidth}px`);
    root.setProperty('--reader-font-size', `${s.fontSize}px`);
    root.setProperty('--reader-line-height', s.lineHeight);
    root.setProperty('--reader-para-spacing', `${s.paragraphSpacing}em`);
    root.setProperty('--reader-font', readerFontValue(s.fontFamily));
    root.setProperty('--reader-brightness', `${s.brightness || 100}%`);
    $('chapterContent').classList.toggle('no-indent', s.indent === false);
    $('pdfTrimBtn')?.classList.toggle('active', this._pdfTrim());
    this._syncTurnModeUI();
    this._updateScrollChapterBar();
    const pdfSpreadBtn = $('pdfSpreadBtn');
    if (pdfSpreadBtn) pdfSpreadBtn.textContent = this._pdfPageMode() === 'spread' ? '双页' : '单页';
    this.layoutPagedView(true);
    this._scheduleBookPageCounts();
    if (this.type === 'pdf' && this.pdfDoc) this.renderPdfPageNow();
    if (this.type === 'comic' && this.book?.pages?.length) this.renderComicPages();
  }
  layoutPagedView(preservePosition = false) {
    if (this.type !== 'reflowable' || this.settings.viewMode !== 'paginated') return;
    const vp = $('chapterViewport');
    const s = this.settings;
    const spread = this.isSpread();
    const availW = vp.clientWidth || window.innerWidth;
    const availH = vp.clientHeight || Math.max(400, window.innerHeight - 150);
    const outer = Math.max(s.pageMargin || 28, spread ? 40 : 28);
    const gap = clamp(Math.round(availW * 0.04), 28, 72);
    // 双页时限制单页最大宽度，保持舒适的行长（约 33 字符/行）和外侧留白
    const maxW = spread ? Math.min(s.contentWidth || 760, 680) : Math.min(s.contentWidth || 760, 900);
    const pageWidth = Math.max(280, Math.min(
      spread ? Math.floor((availW - outer * 2 - gap) / 2) : Math.floor(availW - outer * 2), maxW));
    const totalW = spread ? pageWidth * 2 + gap : pageWidth;
    const left = Math.max(outer, Math.floor((availW - totalW) / 2));
    const marginV = Math.max(30, Math.round(availH * 0.058));
    const root = document.documentElement.style;
    root.setProperty('--page-width', `${pageWidth}px`);
    root.setProperty('--page-gap', `${gap}px`);
    root.setProperty('--page-left', `${left}px`);
    root.setProperty('--page-stage-width', `${totalW}px`);
    root.setProperty('--page-height', `${Math.max(240, availH - marginV * 2)}px`);
    // 宽度/字号/边距变化时按阅读比例映射到新分页，避免“位置乱跳”
    const oldRatio = this.paginatedTotal > 1 ? this.paginatedPage / (this.paginatedTotal - 1) : 0;
    this.columnCount = this.measureColumns();
    if (preservePosition) {
      const newTotal = spread ? Math.max(1, Math.ceil(this.columnCount / 2)) : this.columnCount;
      this.paginatedPage = clamp(Math.round(oldRatio * (newTotal - 1)), 0, newTotal - 1);
    }
    this.updatePagination();
  }
  measureColumns() {
    const el = $('chapterContent');
    const { gap, pageWidth } = this.getPageMetrics();
    const css = getComputedStyle(document.documentElement);
    const pageHeight = parseFloat(css.getPropertyValue('--page-height')) || el.clientHeight || 485;
    // 临时单列不限高，测量全文自然高度（跨章桥接暂时不强制分列）
    el.classList.add('measuring');
    el.style.width = `${pageWidth}px`;
    el.style.columnCount = '1';
    el.style.height = 'auto';
    el.style.overflow = 'visible';
    const fullHeight = el.scrollHeight;
    el.style.width = '';
    el.style.columnCount = '';
    el.style.height = '';
    el.style.overflow = '';
    el.classList.remove('measuring');
    const cols = Math.max(1, Math.ceil((fullHeight - 2) / pageHeight));
    const root = document.documentElement.style;
    root.setProperty('--column-count', String(cols));
    root.setProperty('--columns-width', `${cols * (pageWidth + gap) - gap}px`);
    return cols;
  }
  onResize() {
    this.scheduleStageRelayout();
  }

  // ---------- 事件 ----------
  bindEvents() {
    $('backToShelfBtn').onclick = () => this.close();
    $('readerBackBtn').onclick = () => this.goBack();
    $('tocBtn').onclick = () => this.toggleDrawer('toc');
    $('bookmarkBtn').onclick = () => this.addBookmark();
    $('searchInBookBtn').onclick = () => this.toggleDrawer('search');
    $('settingsBtn').onclick = () => this.toggleSettings();
    $('closeSettingsBtn').onclick = () => this.toggleSettings(false);
    $('doneSettingsBtn').onclick = () => this.toggleSettings(false);
    $('settingsBackBtn').onclick = () => this.toggleSettings(false);
    $('fontDownBtn').onclick = () => this.adjustFontSize(-1);
    $('fontUpBtn').onclick = () => this.adjustFontSize(1);
    $('spreadToggleBtn').onclick = () => {
      const s = this.settings;
      const turningOn = s.pageMode === 'single' || s.viewMode === 'scroll';
      this.ctx.saveSettings(turningOn ? { pageMode: 'spread', viewMode: 'paginated' } : { pageMode: 'single' });
      this.ctx.toast(turningOn ? '已切换为左右双页' : '已切换为单页');
    };
    $('pagerPrev').onclick = () => this.turnPage(-1);
    $('pagerNext').onclick = () => this.turnPage(1);
    $('immersiveExitZone').onclick = () => { if (document.body.classList.contains('immersive')) this.toggleImmersive(); };
    $('prevChapterBtn').onclick = () => this.stepChapter(-1);
    $('nextChapterBtn').onclick = () => this.stepChapter(1);
    $('ttsBtn').onclick = () => this.toggleTts();
    $('autoScrollBtn').onclick = () => this.toggleAutoScroll();
    $('fullscreenBtn').onclick = () => this.toggleImmersive();
    $('helpBtn').onclick = () => { $('helpModal').hidden = false; this.renderShortcuts(); };
    $('closeHelpBtn').onclick = () => { this._shortcutCapture = null; $('helpModal').hidden = true; };
    $('helpModal').onclick = (e) => { if (e.target === $('helpModal')) $('helpModal').hidden = true; };
    const track = $('progressTrack');
    const ratioOf = (e) => { const r = track.getBoundingClientRect(); return clamp((e.clientX - r.left) / r.width, 0, 1); };
    const preview = (ratio) => {
      const info = this.type === 'reflowable' ? this._globalPageInfoForRatio(ratio) : null;
      const label = this.type === 'reflowable'
        ? (info ? `第 ${info.index + 1}/${info.total} 页` : this.book.chapters[Math.round(ratio * (this.book.chapters.length - 1))]?.title || '')
        : `第 ${Math.round(ratio * (this.book.pageCount - 1)) + 1} 页`;
      track.dataset.hover = `${Math.round(ratio * 100)}% · ${label}`;
      if (this._progressDragging) {
        $('progressFill').style.width = `${(ratio * 100).toFixed(1)}%`;
        // 保持百分比文本宽度稳定，避免拖动时挤压轨道导致坐标漂移。
        $('statusRight').textContent = `${Math.round(ratio * 100)}%`;
      }
    };
    track.onmousemove = (e) => { if (!this._progressDragging) preview(ratioOf(e)); };
    track.onclick = (e) => { if (Date.now() < (this._progressClickGuard || 0)) return; this._jumpProgressRatio(ratioOf(e)); };
    track.onpointerdown = (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      this._progressDragging = { id: e.pointerId, moved: false, ratio: ratioOf(e) };
      try { track.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      preview(this._progressDragging.ratio);
    };
    track.onpointermove = (e) => {
      if (!this._progressDragging || this._progressDragging.id !== e.pointerId) return;
      const next = ratioOf(e);
      if (Math.abs(next - this._progressDragging.ratio) > 0.004) this._progressDragging.moved = true;
      this._progressDragging.ratio = next;
      preview(next);
      e.preventDefault();
    };
    const endProgress = (e, commit) => {
      const d = this._progressDragging;
      if (!d || d.id !== e.pointerId) return;
      this._progressDragging = null;
      try { track.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
      const ratio = commit ? ratioOf(e) : d.ratio;
      preview(ratio);
      if (d.moved) {
        this._progressClickGuard = Date.now() + 450;
        if (commit) this._jumpProgressRatio(ratio);
      }
      if (!commit) this._updateGlobalProgressUI();
    };
    track.onpointerup = (e) => endProgress(e, true);
    track.onpointercancel = (e) => endProgress(e, false);

    // 抽屉标签
    document.querySelectorAll('.drawer-tab').forEach(tab => {
      tab.onclick = () => this.switchDrawerTab(tab.dataset.tab);
    });

    // 选区工具条
    this.selectionHandler = (e) => this.onSelection(e);
    document.addEventListener('mouseup', this.selectionHandler);
    this._nativeMenuSuppression = false;
    this._nativeMenuModule = window.Capacitor?.isNativePlatform?.() ? import('/js/mobile/native.js').catch(() => null) : null;
    this.boundNativeSelectionTouch = (e) => {
      if (!window.Capacitor?.isNativePlatform?.()) return;
      const target = e.target;
      if (target?.closest?.('#chapterContent')) this._setNativeSelectionMenuSuppressed(true);
      else if (target?.closest?.('input, textarea, [contenteditable="true"]')) this._setNativeSelectionMenuSuppressed(false);
    };
    document.addEventListener('touchstart', this.boundNativeSelectionTouch, { capture: true, passive: true });
    this.boundSelectionEdgeDown = (e) => {
      if (e.button !== 0 || !this.isPagedTurn() || this._crossPageSelect) return;
      if (!e.target.closest?.('#chapterContent')) return;
      try {
        const caret = document.caretRangeFromPoint?.(e.clientX, e.clientY);
        this._mouseSelectAnchor = caret && $('chapterContent').contains(caret.startContainer)
          ? { container: caret.startContainer, offset: caret.startOffset, clientX: e.clientX }
          : null;
      } catch { this._mouseSelectAnchor = null; }
    };
    this.boundSelectionEdgeMove = (e) => {
      if (e.buttons !== 1 || !this.isPagedTurn()) return;
      // 以实际书页边缘为热区；单页居中时不能把两侧留白算进去，否则用户拖到正文边缘不会触发。
      const rect = ($('pageClip') || $('chapterViewport')).getBoundingClientRect();
      const edge = 44;
      const anchor = this._mouseSelectAnchor;
      if (this.isSpread() && anchor && !this._crossPageSelect) {
        const metrics = this.getPageMetrics();
        const divider = rect.left + metrics.pageWidth + metrics.gap * 0.5;
        if (anchor.clientX < divider && e.clientX > divider) {
          this._armCrossPageFromMouseSelection(1, false, true);
          return;
        }
        if (anchor.clientX > divider && e.clientX < divider) {
          this._armCrossPageFromMouseSelection(-1, false, true);
          return;
        }
      }
      const dir = e.clientX >= rect.right - edge ? 1 : (e.clientX <= rect.left + edge ? -1 : 0);
      if (dir !== this._crossPageHoverDir) {
        clearTimeout(this._crossPageEdgeTimer);
        this._crossPageEdgeTimer = null;
        this._crossPageHoverDir = dir;
        const withinChapter = dir > 0 ? this.paginatedPage + 1 < this.paginatedTotal : (dir < 0 && this.paginatedPage > 0);
        const canRepeat = this._crossPageSelect && this._crossPageSelect.direction === dir;
        if (dir !== 0 && (withinChapter || canRepeat)) {
          const schedule = (delay) => {
            this._crossPageEdgeTimer = setTimeout(() => {
              this._crossPageEdgeTimer = null;
              if (!this._mouseSelectAnchor || this._crossPageHoverDir !== dir || !this.isPagedTurn()) return;
              if (this._turning) return schedule(160);
              let advanced = false;
              if (this._crossPageSelect) advanced = this._continueCrossPageTurn(dir);
              else {
                this._armCrossPageFromMouseSelection(dir);
                advanced = Boolean(this._crossPageSelect) && !this._crossPageSameSpreadArm;
              }
              if (advanced) schedule(720);
              else this._crossPageHoverDir = 0;
            }, delay);
          };
          schedule(this._crossPageSelect ? 420 : 420);
        }
      }
    };
    this.boundSelectionEdgeEnd = (e) => {
      clearTimeout(this._crossPageEdgeTimer);
      this._crossPageEdgeTimer = null;
      this._crossPageHoverDir = 0;
      const wasSelecting = Boolean(this._mouseSelectAnchor);
      this._mouseSelectAnchor = null;
      if (this._crossPageSelect && this._crossPageSameSpreadArm) {
        this._crossPageSameSpreadArm = false;
        this._completeCrossPageAtPoint(e.clientX, e.clientY);
        return;
      }
      if (this._crossPageSelect && wasSelecting) this._crossPageClickGuardUntil = Date.now() + 320;
    };
    document.addEventListener('mousedown', this.boundSelectionEdgeDown, true);
    // 原生划词时浏览器会把鼠标事件捕获到文档层，这里统一监听捕获阶段。
    document.addEventListener('mousemove', this.boundSelectionEdgeMove, true);
    document.addEventListener('mouseup', this.boundSelectionEdgeEnd);
    document.querySelectorAll('#selectionToolbar .hl-dot').forEach(dot => {
      dot.onclick = () => this.addHighlight(dot.dataset.color, this._markStyle || 'highlight');
    });
    document.querySelectorAll('#selectionToolbar .st-btn').forEach(btn => {
      btn.onclick = () => this.addHighlight(this._markColor || 'yellow', btn.dataset.style);
    });
    $('addNoteBtn').onclick = () => this.openNoteModal(null);
    $('copyTextBtn').onclick = async () => {
      try { await navigator.clipboard.writeText(this.selectionText); this.ctx.toast('已复制'); }
      catch { this.ctx.toast('复制失败', true); }
      $('selectionToolbar').hidden = true;
    };
    $('setSelectionStartBtn').onclick = () => this.setSelectionStartPoint();
    $('setSelectionEndBtn').onclick = () => this.setSelectionEndPoint();
    $('crossPageCancelBtn').onclick = () => this.cancelCrossPageSelection();
    $('dictLookupBtn').onclick = () => this.lookupSelection();
    $('dictCloseBtn').onclick = () => this.closeDictPopover();
    $('dictSaveBtn').onclick = () => this.saveDictToNotes();
    $('dictCopyBtn').onclick = () => this.copyDictResult();
    $('dictTabs').onclick = (e) => {
      const tab = e.target.closest?.('.dict-tab');
      if (!tab || !this._dictResult) return;
      this._dictTab = tab.dataset.tab;
      this.renderDictResult(this._dictResult, this._dictQuery, true);
    };
    $('dictPopover').onclick = (e) => {
      const spk = e.target.closest?.('[data-dict-audio], [data-say]');
      if (spk) {
        e.preventDefault();
        const list = spk.dataset.dictAudioList ? spk.dataset.dictAudioList.split('|').filter(Boolean) : null;
        this.playDictAudio(spk.dataset.dictAudio || '', spk.dataset.say || this._dictQuery, spk.dataset.lang || 'zh-CN', list);
        return;
      }
      const chip = e.target.closest?.('[data-dict-word]');
      if (chip) {
        e.preventDefault();
        const w = chip.dataset.dictWord;
        if (w) this.lookupWord(w, $('dictPopover').getBoundingClientRect());
      }
    };
    $('footnoteCloseBtn').onclick = () => this.closeFootnote();
    $('footnoteJumpBtn').onclick = () => this.jumpToFootnote();
    // 灯箱
    $('lbClose').onclick = () => this.closeLightbox();
    $('lbZoomIn').onclick = () => this.zoomLightbox(1.25);
    $('lbZoomOut').onclick = () => this.zoomLightbox(0.8);
    $('lbReset').onclick = () => this.resetLightbox();
    $('imageLightbox').onwheel = (e) => { this.onLightboxWheel(e); };
    $('imageLightbox').onpointerdown = (e) => this.onLightboxPointerDown(e);
    $('imageLightbox').onpointermove = (e) => this.onLightboxPointerMove(e);
    $('imageLightbox').onpointerup = (e) => this.onLightboxPointerUp(e);
    $('imageLightbox').onpointercancel = (e) => this.onLightboxPointerUp(e);
    $('imageLightbox').ondblclick = (e) => { if (e.target.tagName === 'IMG') this.zoomLightbox(this._lbState?.scale > 1.5 ? 0.5 : 1.8); };
    $('imageLightbox').onclick = (e) => { if (e.target === $('imageLightbox')) this.closeLightbox(); };
    $('noteCancelBtn').onclick = () => this.closeNoteModal();
    $('noteSaveBtn').onclick = () => this.saveNote();
    $('noteDeleteBtn').onclick = () => {
      const id = this.editingHighlightId;
      if (!id) return;
      this.closeNoteModal();
      this.removeHighlight(id);
    };
    $('noteInput').onkeydown = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); this.saveNote(); }
    };
    $('noteInput').oninput = () => this._syncNoteCharCount();
    $('noteStarCheck').onchange = (e) => { this._noteStar = e.target.checked; };
    $('noteStyleRow').onclick = (e) => {
      const btn = e.target.closest?.('[data-nstyle]');
      if (!btn) return;
      this._noteStyle = btn.dataset.nstyle;
      this._syncNoteModalControls();
    };
    $('noteColorRow').onclick = (e) => {
      const btn = e.target.closest?.('[data-ncolor]');
      if (!btn) return;
      this._noteColor = btn.dataset.ncolor;
      this._syncNoteModalControls();
    };
    $('noteTags').onclick = (e) => {
      const rm = e.target.closest?.('[data-rm-tag]');
      if (rm) {
        this._noteTags = this._noteTags.filter(t => t !== rm.dataset.rmTag);
        this._renderNoteTagEditor();
      }
    };
    $('noteTagSuggest').onclick = (e) => {
      const add = e.target.closest?.('[data-add-tag]');
      if (add) { this._addNoteTag(add.dataset.addTag); $('noteTagInput').focus(); }
    };
    $('noteTagInput').onkeydown = (e) => {
      if (e.key === 'Enter' || e.key === ',' || e.key === '，' || e.key === '、') {
        e.preventDefault();
        const v = $('noteTagInput').value;
        if (v.trim()) { this._addNoteTag(v); $('noteTagInput').value = ''; }
      } else if (e.key === 'Backspace' && !$('noteTagInput').value && this._noteTags.length) {
        this._noteTags.pop();
        this._renderNoteTagEditor();
      }
    };
    $('noteTagInput').onblur = () => {
      const v = $('noteTagInput').value;
      if (v.trim()) { this._addNoteTag(v); $('noteTagInput').value = ''; }
    };

    // 点击正文：脚注 / 内链、插图放大、已有高亮操作气泡
    $('chapterContent').onclick = (e) => {
      if (this._suppressStageClickUntil && performance.now() < this._suppressStageClickUntil) {
        e.preventDefault(); e.stopPropagation(); return;
      }
      if (this._crossPageSelect) {
        if (Date.now() < (this._crossPageClickGuardUntil || 0)) return;
        this._completeCrossPageAtPoint(e.clientX, e.clientY);
        e.stopPropagation();
        e.preventDefault();
        return;
      }
      const noteCard = e.target.closest?.('.inline-note[data-note-for]');
      if (noteCard) {
        e.stopPropagation();
        if (!noteCard.classList.contains('expanded')) {
          noteCard.classList.add('expanded');
          noteCard.title = '点按编辑这条笔记';
          return;
        }
        const h = (this.book.highlights || []).find(x => x.id === noteCard.dataset.noteFor);
        if (h) this.openNoteModal(h);
        return;
      }
      const a = e.target.closest?.('a');
      if (a && this.handleContentLink(a, e)) return;
      const img = e.target.closest?.('img');
      if (img && !e.target.closest('mark')) {
        e.stopPropagation();
        this.openLightbox(img.currentSrc || img.src, img.alt || '');
        return;
      }
      const mark = e.target.closest?.('mark[data-hid]');
      if (!mark) return;
      e.stopPropagation();
      this.openHighlightPopover(mark.dataset.hid, mark);
    };
    // 点击浮层外任意位置：关闭脚注 / 查词浮层
    if (this.boundUtilityDismiss) document.removeEventListener('mousedown', this.boundUtilityDismiss, true);
    this.boundUtilityDismiss = (e) => {
      if (!e.target.closest?.('#footnotePopover, a')) this.closeFootnote();
      if (!e.target.closest?.('#dictPopover, #selectionToolbar, #dictLookupBtn')) this.closeDictPopover();
    };
    document.addEventListener('mousedown', this.boundUtilityDismiss, true);
    document.querySelectorAll('#highlightPopover [data-hp-color]').forEach(dot => {
      dot.onclick = () => this.setHighlightColor(this.popoverHighlightId, dot.dataset.hpColor);
    });
    document.querySelectorAll('#highlightPopover [data-hp-style]').forEach(btn => {
      btn.onclick = () => this.setHighlightStyle(this.popoverHighlightId, btn.dataset.hpStyle);
    });
    $('hpStarBtn').onclick = () => this.toggleHighlightStar(this.popoverHighlightId);
    $('hpCopyBtn').onclick = () => this.copyHighlight(this.popoverHighlightId);
    $('hpMoreBtn').onclick = () => {
      const panel = $('hpMorePanel');
      panel.hidden = !panel.hidden;
      $('hpMoreBtn').textContent = panel.hidden ? '更多' : '收起';
      $('hpMoreBtn').setAttribute('aria-expanded', String(!panel.hidden));
    };
    $('hpSideBtn').onclick = () => {
      const id = this.popoverHighlightId;
      this.closeHighlightPopover();
      this.toggleDrawer('notes');
      if (id) setTimeout(() => document.querySelector(`#pane-notes .saved-item[data-hid="${cssEsc(id)}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 80);
    };
    $('hpNoteBtn').onclick = () => {
      const h = (this.book.highlights || []).find(x => x.id === this.popoverHighlightId);
      this.closeHighlightPopover();
      if (h) this.openNoteModal(h);
    };
    $('hpDeleteBtn').onclick = () => {
      const id = this.popoverHighlightId;
      this.closeHighlightPopover();
      if (id) this.removeHighlight(id);
    };
    // 点击气泡外部关闭
    if (this.boundPopoverDismiss) document.removeEventListener('mousedown', this.boundPopoverDismiss);
    this.boundPopoverDismiss = (e) => {
      if (!$('highlightPopover').hidden && !e.target.closest('#highlightPopover')) this.closeHighlightPopover();
    };
    document.addEventListener('mousedown', this.boundPopoverDismiss);

    // 通用确认弹窗
    $('confirmCancelBtn').onclick = () => { $('confirmModal').hidden = true; this._confirmFn = null; };
    $('confirmOkBtn').onclick = async () => {
      const fn = this._confirmFn;
      $('confirmModal').hidden = true;
      this._confirmFn = null;
      if (fn) await fn();
    };

    // 点击设置抽屉以外的任何区域都收起抽屉；点击正文只负责收起，不误触翻页
    if (this.boundDocDismiss) document.removeEventListener('mousedown', this.boundDocDismiss, true);
    this.boundDocDismiss = (e) => {
      if ($('settingsDrawer').hidden) return;
      if (e.target.closest?.('#settingsDrawer, #settingsBtn')) return;
      this._suppressStageClickUntil = performance.now() + 320;
      this.toggleSettings(false);
    };
    document.addEventListener('mousedown', this.boundDocDismiss, true);
    $('readerStage').addEventListener('click', (e) => {
      if (!$('settingsDrawer').hidden || performance.now() < this._suppressStageClickUntil) {
        if (!$('settingsDrawer').hidden) this.toggleSettings(false);
        e.stopPropagation();
        e.preventDefault();
      }
    }, true);

    // 书内搜索
    $('bookSearchBtn').onclick = () => this.searchInBook();
    $('bookSearchInput').onkeydown = (e) => { if (e.key === 'Enter') this.searchInBook(); };

    // 滚轮翻页 / Ctrl+滚轮调字号
    this.boundWheel = (e) => this.onWheel(e);
    $('chapterViewport').addEventListener('wheel', this.boundWheel, { passive: false });
    $('pdfScroll').addEventListener('wheel', this.boundWheel, { passive: false });
    $('comicStage').addEventListener('wheel', this.boundWheel, { passive: false });

    // 滚动保存进度 + 实时刷新全书百分比 + 上下滑动章节边界上拉/下拉切章
    this.boundScroll = () => {
      if (this.type !== 'reflowable' || this.settings.viewMode === 'paginated') return;
      const el = $('chapterViewport');
      const max = el.scrollHeight - el.clientHeight;
      this.scrollRatio = max > 0 ? clamp(el.scrollTop / max, 0, 1) : 0;
      if (!this._scrollUiRaf) {
        this._scrollUiRaf = requestAnimationFrame(() => {
          this._scrollUiRaf = 0;
          this._updateGlobalProgressUI();
        });
      }
      this.scheduleSave();
    };
    $('chapterViewport').addEventListener('scroll', this.boundScroll, { passive: true });
    this._boundScrollPullStart = (e) => {
      if (this.type !== 'reflowable' || this.settings.viewMode === 'paginated' || e.touches?.length !== 1) {
        this._scrollPull = null;
        return;
      }
      const el = $('chapterViewport');
      const max = Math.max(0, el.scrollHeight - el.clientHeight);
      this._scrollPull = {
        y: e.touches[0].clientY,
        x: e.touches[0].clientX,
        atTop: el.scrollTop <= 3,
        atBottom: el.scrollTop >= max - 4
      };
    };
    this._boundScrollPullEnd = (e) => {
      const p = this._scrollPull;
      this._scrollPull = null;
      if (!p || this.type !== 'reflowable' || this.settings.viewMode === 'paginated') return;
      const t = e.changedTouches?.[0];
      if (!t) return;
      const dy = t.clientY - p.y;
      const dx = t.clientX - p.x;
      if (Math.abs(dy) < 68 || Math.abs(dy) < Math.abs(dx) * 1.4) return;
      const el = $('chapterViewport');
      const max = Math.max(0, el.scrollHeight - el.clientHeight);
      if (dy < 0 && p.atBottom && el.scrollTop >= max - 4 && this.chapterIndex + 1 < this.book.chapters.length) {
        this.loadChapter(this.chapterIndex + 1, { scrollRatio: 0 });
      } else if (dy > 0 && p.atTop && el.scrollTop <= 3 && this.chapterIndex > 0) {
        this.loadChapter(this.chapterIndex - 1, { scrollRatio: 1 });
      }
    };
    $('chapterViewport').addEventListener('touchstart', this._boundScrollPullStart, { passive: true });
    $('chapterViewport').addEventListener('touchend', this._boundScrollPullEnd, { passive: true });

    // 区分「拖拽划词」与「点击翻页」
    $('readerStage').addEventListener('mousedown', (e) => {
      this._downPos = { x: e.clientX, y: e.clientY };
    });
    const wasDrag = (e) => this._downPos && Math.hypot(e.clientX - this._downPos.x, e.clientY - this._downPos.y) > 6;

    // 书本翻页点击热区：按书脊中线划分左右页，书脊附近留死区防误触
    const vpEl = $('chapterViewport');
    const turnAxis = () => {
      const rect = vpEl.getBoundingClientRect();
      const css = getComputedStyle(document.documentElement);
      const left = parseFloat(css.getPropertyValue('--page-left')) || 24;
      const pageWidth = parseFloat(css.getPropertyValue('--page-width')) || 700;
      const gap = parseFloat(css.getPropertyValue('--page-gap')) || 56;
      const totalW = this.isSpread() ? pageWidth * 2 + gap : pageWidth;
      return { spine: rect.left + left + totalW / 2, dead: Math.max(20, gap / 2 + 8) };
    };
    vpEl.onclick = (e) => {
      if (this.type !== 'reflowable' || this.settings.viewMode !== 'paginated') return;
      if (this._crossPageSelect) return;
      if (wasDrag(e) || window.getSelection()?.toString().trim()) return;
      if (e.target.closest('a, button, .selection-toolbar, mark[data-hid]')) return;
      const { spine, dead } = turnAxis();
      if (Math.abs(e.clientX - spine) < dead) return;
      this.turnPage(e.clientX < spine ? -1 : 1);
    };
    // 悬停时提示可点击的翻页方向
    vpEl.addEventListener('mousemove', (e) => {
      if (this.type !== 'reflowable' || this.settings.viewMode !== 'paginated') return;
      if (!window.matchMedia?.('(hover: hover) and (pointer: fine)').matches) return;
      const { spine, dead } = turnAxis();
      vpEl.classList.add('turn-hint-on');
      vpEl.classList.toggle('hint-prev', e.clientX < spine - dead);
      vpEl.classList.toggle('hint-next', e.clientX > spine + dead);
    });
    vpEl.addEventListener('mouseleave', () => vpEl.classList.remove('turn-hint-on', 'hint-prev', 'hint-next'));

    // PDF 页面点击左右半边翻页；双击切换缩放（触屏点按两侧立即翻页，不再苦等 230ms）
    $('pdfScroll').onclick = (e) => {
      if (!this.isPagedTurn()) return;
      if (wasDrag(e) || window.getSelection()?.toString().trim()) return;
      if (e.target.closest('button, input')) return;
      if (performance.now() < this._suppressStageClickUntil) return;
      const rect = $('pdfScroll').getBoundingClientRect();
      const relX = (e.clientX - rect.left) / Math.max(1, rect.width);
      const side = relX < 0.5 ? -1 : 1;
      const coarse = window.matchMedia?.('(hover: none), (pointer: coarse)').matches;
      if (coarse && (relX < 0.32 || relX > 0.68)) {
        this.turnPage(side);
        return;
      }
      clearTimeout(this._pdfClickTimer);
      this._pdfClickTimer = setTimeout(() => {
        if (performance.now() < this._suppressStageClickUntil) return;
        this.turnPage(side);
      }, 190);
    };
    $('pdfScroll').ondblclick = (e) => {
      if (e.target.closest('button, input')) return;
      clearTimeout(this._pdfClickTimer);
      e.preventDefault();
      this.togglePdfZoom();
    };

    // PDF 控件
    $('pdfPrevBtn').onclick = () => this.isPagedTurn() ? this.turnPage(-1) : this.goToPage(this.pageStep(-1));
    $('pdfNextBtn').onclick = () => this.isPagedTurn() ? this.turnPage(1) : this.goToPage(this.pageStep(1));
    $('pdfPageInput').onchange = () => this.goToPage(Number($('pdfPageInput').value));
    $('pdfZoomIn').onclick = () => { this._pdfFit = false; this.zoom = clamp(this.zoom + 0.15, 0.5, 3); this._pdfBitmapCache?.clear(); this.renderPdfPageNow(); };
    $('pdfZoomOut').onclick = () => { this._pdfFit = false; this.zoom = clamp(this.zoom - 0.15, 0.5, 3); this._pdfBitmapCache?.clear(); this.renderPdfPageNow(); };
    $('pdfFitBtn').onclick = async () => {
      const w = $('pdfScroll').clientWidth / (this.isSpread() ? 2 : 1);
      this.zoom = await fitWidthScale(this.pdfDoc, this.page, w, this.rotation);
      this._pdfFit = true;
      this._pdfBitmapCache?.clear();
      this.renderPdfPageNow();
    };
    $('pdfRotateBtn').onclick = () => { this.rotation = (this.rotation + 90) % 360; this._pdfFit = true; this._pdfBitmapCache?.clear(); this.renderPdfPageNow(); };
    $('pdfTrimBtn').onclick = () => {
      const trim = !this._pdfTrim();
      this._pdfBitmapCache?.clear();
      this._savePdfPrefs({ trim });
      this.ctx.saveSettings?.({ pdfTrim: trim });
    };
    $('pdfManualCropBtn').onclick = () => { void this.openPdfManualCrop(); };
    $('pdfCropCloseBtn').onclick = () => { $('pdfCropModal').hidden = true; };
    $('pdfCropCancelBtn').onclick = () => { $('pdfCropModal').hidden = true; };
    $('pdfCropModal').onclick = (e) => { if (e.target === $('pdfCropModal')) $('pdfCropModal').hidden = true; };
    for (const id of ['pdfCropLeft', 'pdfCropTop', 'pdfCropRight', 'pdfCropBottom']) $(id).oninput = () => this._updatePdfCropOverlay();
    $('pdfCropResetBtn').onclick = () => {
      for (const id of ['pdfCropLeft', 'pdfCropTop', 'pdfCropRight', 'pdfCropBottom']) $(id).value = '0';
      this._updatePdfCropOverlay();
    };
    $('pdfCropApplyBtn').onclick = () => { this._pdfBitmapCache?.clear(); this._applyPdfCrop(); };
    $('pdfFlowBtn').onclick = () => {
      const nextMode = this._pdfFlow() === 'continuous' ? (this.settings.pageEffect || 'flip') : 'vscroll';
      this.setTurnMode(nextMode);
    };
    if ($('pdfTurnBtn')) $('pdfTurnBtn').onclick = () => {
      const order = ['flip', 'slide', 'vscroll', 'fade', 'none'];
      const names = { flip: '仿真翻页', slide: '左右滑动', vscroll: '上下滑动', fade: '淡入淡出', none: '无动画' };
      const cur = this.getTurnMode();
      const next = order[(order.indexOf(cur) + 1) % order.length];
      this.setTurnMode(next);
      const el = $('pageFlash');
      if (el) {
        el.textContent = `翻页模式：${names[next]}`;
        el.classList.add('show');
        clearTimeout(this._flashTimer);
        this._flashTimer = setTimeout(() => el.classList.remove('show'), 950);
      }
    };
    if ($('pdfSpreadBtn')) $('pdfSpreadBtn').onclick = () => {
      this._pdfBitmapCache?.clear();
      this._savePdfPrefs({ pageMode: this._pdfPageMode() === 'spread' ? 'single' : 'spread' });
      this.applySettings();
    };

    // 漫画控件
    $('comicPrevBtn').onclick = () => this.isPagedTurn() ? this.turnPage(-1) : this.goToPage(this.pageStep(-1));
    $('comicNextBtn').onclick = () => this.isPagedTurn() ? this.turnPage(1) : this.goToPage(this.pageStep(1));
    $('comicFitSelect').onchange = () => $('comicStage').classList.toggle('fit-width', $('comicFitSelect').value === 'width');
    $('comicStage').onclick = (e) => {
      if (!this.isPagedTurn()) return;
      if (wasDrag(e)) return;
      if (performance.now() < this._suppressStageClickUntil) return;
      const rect = e.currentTarget.getBoundingClientRect();
      const x = (e.clientX - rect.left) / rect.width;
      const rtl = this.settings.comicDirection === 'rtl';
      const atLeft = x < 0.3;
      const atRight = x > 0.7;
      const dir = (rtl ? atRight : atLeft) ? -1 : (rtl ? atLeft : atRight) ? 1 : 0;
      if (!dir) return;
      const coarse = window.matchMedia?.('(hover: none), (pointer: coarse)').matches;
      if (coarse) {
        this.turnPage(dir);
        return;
      }
      clearTimeout(this._comicClickTimer);
      this._comicClickTimer = setTimeout(() => {
        if (performance.now() < this._suppressStageClickUntil) return;
        this.turnPage(dir);
      }, 190);
    };
    $('comicStage').ondblclick = (e) => {
      clearTimeout(this._comicClickTimer);
      const spread = this.isSpread() && !$('comicImage2').hidden;
      const img = spread && e.clientX > (e.currentTarget.getBoundingClientRect().left + e.currentTarget.getBoundingClientRect().width / 2)
        ? $('comicImage2') : $('comicImage');
      const src = img?.currentSrc || img?.src;
      if (src) { e.preventDefault(); this.openLightbox(src, this.pageLabel()); }
    };
    // 触屏：单指滑动跟随翻页 / 双指捏合缩放；阻止浏览器默认双指缩放
    this.bindStageGestures();
    if (!this.boundTouchMove) {
      this.boundTouchMove = (e) => {
        if (e.touches && e.touches.length >= 2) e.preventDefault();
      };
      document.querySelectorAll('#pdfScroll, #comicStage, #imageLightbox').forEach(el =>
        el.addEventListener('touchmove', this.boundTouchMove, { passive: false }));
    }
  }

  // ---------- 手势：拖动跟手翻页 / 双指捏合缩放 ----------
  bindStageGestures() {
    const stage = $('readerStage');
    stage.onpointerdown = (e) => this.onStagePointerDown(e);
    stage.onpointermove = (e) => this.onStagePointerMove(e);
    stage.onpointerup = (e) => this.onStagePointerUp(e);
    stage.onpointercancel = (e) => this.onStagePointerCancel(e);
  }
  onStagePointerDown(e) {
    if (!$('imageLightbox').hidden) return;
    if (this._crossPageSelect) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (!$('selectionToolbar').hidden && e.target.closest?.('#selectionToolbar')) return;
    if (e.target.closest?.('button, input, select, textarea, .selection-toolbar, .highlight-popover, .footnote-popover, .dict-popover, .modal-overlay, #sideDrawer, #settingsDrawer, .pdf-toolbar, .comic-toolbar, .chapter-nav, .reader-toolbar, .reader-statusbar, .pager-arrow, .immersive-exit-zone, a, mark[data-hid]')) return;
    // 桌面端鼠标在正文上拖动保留给“划词选择”，不触发跟手翻页；触摸拖动与空白处拖动仍可翻页
    if (e.pointerType === 'mouse' && this.type === 'reflowable' && e.target.closest?.('#chapterContent') && !e.target.closest?.('img, svg, figure')) return;
    if (!this.isPagedTurn() && this.type !== 'reflowable') return;
    let g = this._drag;
    if (!g) {
      g = this._drag = {
        pointers: new Map(), startX: e.clientX, startY: e.clientY, startT: performance.now(),
        axis: null, pointerType: e.pointerType || 'mouse', dragging: false, pinch: null,
        direction: 1, lastX: e.clientX, lastT: performance.now(), moved: false
      };
    }
    g.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (g.pointers.size === 2 && this.type === 'reflowable') {
      const pts = [...g.pointers.values()];
      if (this._isImageOnlyChapter()) {
        const z = this._imageZoom || { scale: 1, tx: 0, ty: 0 };
        g.imagePinch = true;
        g.pinch = {
          startDist: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1, ratio: 1,
          startScale: z.scale, startTx: z.tx, startTy: z.ty,
          startMid: { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 }
        };
        g.axis = 'pinch';
      } else {
        g.pinch = { startDist: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1, ratio: 1, startFont: Number(this.settings.fontSize) || 18 };
        g.axis = 'pinch';
      }
    } else if (g.pointers.size === 2 && (this.type === 'pdf' || this.type === 'comic')) {
      const pts = [...g.pointers.values()];
      g.pinch = { startDist: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1, ratio: 1 };
      g.axis = 'pinch';
      const pair = this.type === 'pdf' ? $('pdfPages') : $('comicPages');
      pair.classList.add('pinching', 'dragging');
    }
    if (g.pointers.size === 1 && this.type === 'reflowable' && this._isImageOnlyChapter() && (this._imageZoom?.scale || 1) > 1.01) {
      const z = this._imageZoom;
      g.imagePan = { startTx: z.tx, startTy: z.ty };
    }
  }
  onStagePointerMove(e) {
    const g = this._drag;
    if (!g) return;
    if (!g.pointers.has(e.pointerId)) return;
    g.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (g.axis === 'pinch' && g.pinch && g.imagePinch) {
      const pts = [...g.pointers.values()];
      if (pts.length >= 2) {
        const ratio = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) / g.pinch.startDist;
        const z = this._imageZoom;
        z.scale = clamp(g.pinch.startScale * ratio, 1, 5);
        const mid = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
        z.tx = g.pinch.startTx + (mid.x - g.pinch.startMid.x);
        z.ty = g.pinch.startTy + (mid.y - g.pinch.startMid.y);
        this._applyImageZoom();
        if (e.cancelable) e.preventDefault();
      }
      return;
    }
    if (g.imagePan && (g.axis === 'image-pan' || !g.axis)) {
      const dx = e.clientX - g.startX, dy = e.clientY - g.startY;
      if (Math.hypot(dx, dy) < 3) return;
      g.axis = 'image-pan';
      g.moved = true;
      const img = document.querySelector('#chapterContent img');
      const maxX = img ? Math.max(0, img.clientWidth * (this._imageZoom.scale - 1) / 2) : 0;
      const wantedTx = g.imagePan.startTx + dx;
      g.edgeDirection = wantedTx < -maxX - 30 ? 1 : (wantedTx > maxX + 30 ? -1 : 0);
      this._imageZoom.tx = g.imagePan.startTx + dx;
      this._imageZoom.ty = g.imagePan.startTy + dy;
      this._applyImageZoom();
      if (e.cancelable) e.preventDefault();
      return;
    }
    if (!this.isPagedTurn() && g.axis !== 'pinch' && g.pointers.size < 2) return;
    if (g.axis === 'pinch' && g.pinch) {
      const pts = [...g.pointers.values()];
      if (pts.length >= 2) {
        const ratio = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) / g.pinch.startDist;
        g.pinch.ratio = clamp(ratio, 0.4, 3.2);
        this.previewPinch(g.pinch.ratio);
        if (e.cancelable) e.preventDefault();
      }
      return;
    }
    if (g.axis === 'pinch') return;
    if (g.axis === 'done' || g.axis === 'text' || g.axis === 'y') return;
    const dx = e.clientX - g.startX;
    const dy = e.clientY - g.startY;
    if (!g.axis) {
      if (Math.hypot(dx, dy) < 8) return;
      if (e.pointerType === 'mouse' && window.getSelection()?.toString().trim()) { g.axis = 'text'; return; }
      if (Math.abs(dx) > Math.abs(dy) * 1.15) {
        // 放大后的 PDF 横向拖动用于滚动页面而不是翻页
        if (this.type === 'pdf' && $('pdfScroll').scrollWidth > $('pdfScroll').clientWidth + 4) {
          g.axis = 'scroll';
          g.startScrollLeft = $('pdfScroll').scrollLeft;
        } else {
          if (this.type === 'reflowable' && !$('chapterViewport').classList.contains('paginated')) { g.axis = 'none'; return; }
          g.axis = 'x';
          g.dragging = true;
          g.direction = dx < 0 ? 1 : -1;
          if (this.type === 'reflowable') $('chapterViewport').classList.add('dragging');
          else (this.type === 'pdf' ? $('pdfPages') : $('comicPages')).classList.add('dragging');
        }
      } else {
        g.axis = 'y';
        return;
      }
    }
    if (g.axis === 'scroll') {
      if (e.cancelable) e.preventDefault();
      const scroller = $('pdfScroll');
      const max = Math.max(0, scroller.scrollWidth - scroller.clientWidth);
      const wanted = g.startScrollLeft - dx;
      scroller.scrollLeft = clamp(wanted, 0, max);
      g.moved = true;
      g.edgeDirection = wanted > max + 34 ? 1 : (wanted < -34 ? -1 : 0);
      return;
    }
    if (g.axis === 'x' && g.dragging) {
      if (e.cancelable) e.preventDefault();
      g.moved = true;
      g.lastX = e.clientX;
      g.lastY = e.clientY;
      g.lastT = performance.now();
      this.applyFollowDrag(dx, g);
    }
  }
  onStagePointerUp(e) {
    const g = this._drag;
    if (!g) return;
    g.pointers.delete(e.pointerId);
    if (g.pinch) {
      if (g.pointers.size >= 1) return; // 等待所有手指抬起再统一处理
      const ratio = g.pinch.ratio;
      const imagePinch = !!g.imagePinch;
      g.pinch = null;
      g.axis = 'done';
      if (imagePinch) this._endImagePinch(ratio); else this.endPinch(ratio);
      this._drag = null;
      return;
    }
    if (g.axis === 'scroll' || g.axis === 'image-pan') {
      if (g.pointers.size === 0) {
        this._suppressStageClickUntil = performance.now() + 380;
        const dir = g.edgeDirection || 0;
        this._drag = null;
        if (dir && this.canTurn(dir)) this.turnPage(dir);
      }
      return;
    }
    if (g.axis === 'x' && g.dragging) {
      this.finishFollowDrag(g, e, e.type !== 'pointercancel');
    } else if (g.axis === 'scroll' || g.axis === 'text' || g.axis === 'y' || g.axis === 'none' || !g.axis) {
      if (g.pointers.size === 0) this.resetDrag();
    }
  }
  onStagePointerCancel(e) {
    const g = this._drag;
    if (!g) return;
    g.pointers.delete(e.pointerId);
    if (g.pinch && g.pointers.size === 0) {
      if (g.imagePinch) this._endImagePinch(g.pinch.ratio || 1); else this.endPinch(1);
      this._drag = null;
      return;
    }
    if (g.pointers.size === 0) {
      if (g.dragging) this.finishFollowDrag(g, e, false);
      else this.resetDrag();
    }
  }
  applyFollowDrag(dx, g) {
    // 拖动中途如果正在播上一页的残留动画，先干净收尾
    if (this._turning && this._cancelActiveTurnAnim) this._cancelActiveTurnAnim();
    const curDir = Math.abs(dx) > 4 ? (dx < 0 ? 1 : -1) : g.direction;
    const canDir = this.canTurn(curDir);
    const effect = this.pageEffect;

    // 1) 仿真模式：整张书页（含上下左右留白与页眉页脚）单指实时跟手卷页
    if (effect === 'flip' && canDir) {
      if (g.slide) { this._teardownInteractiveSlide(g.slide); g.slide = null; }
      if (g.curl && g.curl.dir !== curDir) {
        this._teardownInteractiveCurl(g.curl);
        g.curl = null;
      }
      if (!g.curl) g.curl = this._beginInteractiveCurl(curDir);
      if (g.curl) {
        const span = Math.max(180, g.curl.width * 0.92);
        const p = clamp(Math.abs(dx) / span, 0.004, 0.97);
        const yRel = ((g.lastY ?? g.startY) - g.curl.screenMidY) / Math.max(180, g.curl.height);
        const tilt = clamp(-yRel * 6.5 * (curDir > 0 ? 1 : -1), -6, 6);
        this._setCurlProgress(g.curl, p, tilt);
        return;
      }
    } else if (g.curl) {
      this._teardownInteractiveCurl(g.curl);
      g.curl = null;
    }

    // 2) 左右滑动模式：整张书页全宽全高覆盖平移 + 底层新页微视差跟进（不再只挪中间文字框）
    if (effect === 'slide' && canDir) {
      if (g.slide && g.slide.dir !== curDir) {
        this._teardownInteractiveSlide(g.slide);
        g.slide = null;
      }
      if (!g.slide) g.slide = this._beginInteractiveSlide(curDir);
      if (g.slide) {
        const p = clamp(Math.abs(dx) / Math.max(160, g.slide.width), 0.002, 0.98);
        this._setSlideProgress(g.slide, p);
        return;
      }
    } else if (g.slide) {
      this._teardownInteractiveSlide(g.slide);
      g.slide = null;
    }

    // 3) 淡入 / 无动画 / 首尾页边界阻尼：整页视口级轻微阻尼反馈
    const offset = canDir
      ? clamp(dx * 0.45, -window.innerWidth * 0.35, window.innerWidth * 0.35)
      : clamp(dx * 0.16, -26, 26);
    g.lastOffset = offset;
    if (this.type === 'reflowable') {
      $('chapterViewport').style.transform = `translate3d(${offset.toFixed(1)}px, 0, 0)`;
    } else {
      const pair = this.type === 'pdf' ? $('pdfPages') : $('comicPages');
      pair.style.transform = `translate3d(${offset.toFixed(1)}px, 0, 0)`;
    }
  }
  finishFollowDrag(g, e, allowTurn) {
    const dx = (e.clientX ?? g.lastX) - g.startX;
    const dt = Math.max(1, performance.now() - g.startT);
    const speed = Math.abs(dx) / dt;
    const spread = this.isSpread();
    const threshold = g.pointerType === 'touch'
      ? Math.min(82, Math.max(38, window.innerWidth * 0.07))
      : Math.max(68, (spread ? 300 : 500) * 0.2);
    const shouldTurn = allowTurn && (Math.abs(dx) >= threshold || (speed > 0.45 && Math.abs(dx) > 18));
    const dir = Math.abs(dx) > 6 ? (dx < 0 ? 1 : -1) : g.direction;
    this._suppressStageClickUntil = performance.now() + 360;

    // 仿真跟手卷页松手：翻过则从当前折痕无缝滑完剩余角度，取消则柔和回弹到平铺
    if (g.curl) {
      const curl = g.curl;
      g.curl = null;
      if (this.type === 'reflowable') $('chapterViewport')?.classList.remove('dragging');
      else (this.type === 'pdf' ? $('pdfPages') : $('comicPages'))?.classList.remove('dragging', 'pinching');
      this._drag = null;
      if (shouldTurn && dir === curl.dir && this.canTurn(dir)) {
        this.turnPage(dir, { activeCurl: curl, speed });
      } else {
        this._cancelInteractiveCurl(curl);
      }
      return;
    }

    // 整页左右覆盖滑动松手：无缝滑完或柔和弹回原位
    if (g.slide) {
      const slide = g.slide;
      g.slide = null;
      if (this.type === 'reflowable') $('chapterViewport')?.classList.remove('dragging');
      else (this.type === 'pdf' ? $('pdfPages') : $('comicPages'))?.classList.remove('dragging', 'pinching');
      this._drag = null;
      if (shouldTurn && dir === slide.dir && this.canTurn(dir)) {
        this.turnPage(dir, { activeSlide: slide, speed });
      } else {
        this._cancelInteractiveSlide(slide);
      }
      return;
    }

    const dragOffset = Number(g.lastOffset) || 0;
    if (this.type === 'reflowable') {
      const vp = $('chapterViewport');
      vp.classList.remove('dragging');
      vp.style.transform = '';
      this._drag = null;
      if (shouldTurn) {
        if (this.canTurn(dir)) {
          this.turnPage(dir, { dragOffset });
        } else {
          this.updatePagination();
          this.edgeFeedback(dir);
        }
      } else {
        this.updatePagination();
      }
    } else {
      const pair = this.type === 'pdf' ? $('pdfPages') : $('comicPages');
      pair.classList.remove('dragging', 'pinching');
      pair.style.transform = '';
      this._drag = null;
      if (shouldTurn) {
        if (this.canTurn(dir)) this.turnPage(dir, { dragOffset });
        else this.edgeFeedback(dir);
      }
    }
  }
  resetDrag() {
    const g = this._drag;
    this._drag = null;
    if (!g) return;
    if (g.curl) {
      this._teardownInteractiveCurl(g.curl);
      g.curl = null;
    }
    if (g.slide) {
      this._teardownInteractiveSlide(g.slide);
      g.slide = null;
    }
    if (g.dragging) {
      const vp = $('chapterViewport');
      if (vp) {
        vp.classList.remove('dragging');
        vp.style.transform = '';
      }
      if (vp && this.type === 'reflowable') $('chapterContent').style.transform = '';
      ['pdfPages', 'comicPages'].forEach(id => { const el = $(id); if (el) { el.classList.remove('dragging', 'pinching'); el.style.transform = ''; } });
      if (this.type === 'reflowable') this.updatePagination();
    }
  }
  _isImageOnlyChapter() {
    const content = $('chapterContent');
    if (!content || !$('chapterViewport')?.classList.contains('paginated')) return false;
    const imgs = [...content.querySelectorAll('img')].filter(img => img.getBoundingClientRect().width > 0);
    if (imgs.length !== 1) return false;
    const clone = content.cloneNode(true);
    clone.querySelectorAll('style, script').forEach(el => el.remove());
    return clone.textContent.replace(/\s+/g, '').length < 20;
  }
  _applyImageZoom() {
    const img = document.querySelector('#chapterContent img');
    const z = this._imageZoom;
    if (!img || !z) return;
    const immersive = document.body.classList.contains('immersive');
    if (z.scale < 1) z.scale = 1;
    if (z.scale <= 1.001 && !immersive) {
      z.scale = 1; z.tx = 0; z.ty = 0;
      img.style.transform = ''; img.style.transformOrigin = ''; img.style.transition = '';
      return;
    }
    if (immersive && $('pageClip')) {
      const saved = img.style.transform;
      img.style.transform = 'none';
      const b = img.getBoundingClientRect(), c = $('pageClip').getBoundingClientRect();
      img.style.transform = saved;
      const dx = c.left + c.width / 2 - (b.left + b.width / 2);
      const dy = c.top + c.height / 2 - (b.top + b.height / 2);
      const extraX = Math.max(0, (b.width * z.scale - c.width) / 2);
      const extraY = Math.max(0, (b.height * z.scale - c.height) / 2);
      z.tx = clamp(z.tx, dx - extraX, dx + extraX);
      z.ty = clamp(z.ty, dy - extraY, dy + extraY);
    } else {
      const maxX = Math.max(0, img.clientWidth * (z.scale - 1) / 2);
      const maxY = Math.max(0, img.clientHeight * (z.scale - 1) / 2);
      z.tx = clamp(z.tx, -maxX, maxX);
      z.ty = clamp(z.ty, -maxY, maxY);
    }
    img.style.transformOrigin = 'center center';
    img.style.transition = 'none';
    img.style.transform = `translate(${z.tx.toFixed(1)}px, ${z.ty.toFixed(1)}px) scale(${z.scale.toFixed(3)})`;
  }
  _fitImmersiveImageCover() {
    const img = document.querySelector('#chapterContent img'), clip = $('pageClip');
    if (!img || !clip) return;
    const saved = img.style.transform;
    img.style.transform = 'none';
    const b = img.getBoundingClientRect(), c = clip.getBoundingClientRect();
    img.style.transform = saved;
    const target = Math.min(5, Math.max(1, c.height / Math.max(1, b.height)));
    this._imageImmersiveMinScale = target;
    this._imageZoom = {
      scale: target,
      tx: c.left + c.width / 2 - (b.left + b.width / 2),
      ty: c.top + c.height / 2 - (b.top + b.height / 2)
    };
    this._applyImageZoom();
  }
  _endImagePinch(ratio) {
    const z = this._imageZoom || { scale: 1, tx: 0, ty: 0 };
    if (document.body.classList.contains('immersive')) {
      // 沉浸模式默认铺满高度，但允许用户主动捏合缩小查看整页；最小缩回 100%，不再强制锁在铺满比例。
      if (z.scale < 1) z.scale = 1;
      this._imageZoom = z;
    } else if (z.scale <= 1.02) this._imageZoom = { scale: 1, tx: 0, ty: 0 };
    this._applyImageZoom();
    const el = $('pageFlash');
    if (el) {
      const immersive = document.body.classList.contains('immersive');
      const cover = this._imageImmersiveMinScale || 1;
      el.textContent = this._imageZoom.scale > 1.001
        ? (immersive && this._imageZoom.scale >= cover - 0.01
          ? `沉浸阅读 · 铺满屏幕 ${Math.round(this._imageZoom.scale * 100)}%`
          : `图片缩放 ${Math.round(this._imageZoom.scale * 100)}%`)
        : '已还原图片';
      el.classList.add('show');
      clearTimeout(this._flashTimer);
      this._flashTimer = setTimeout(() => el.classList.remove('show'), 900);
    }
  }
  previewPinch(ratio) {
    if (this.type === 'reflowable') {
      const fs = clamp(Math.round((this._drag?.pinch?.startFont || this.settings.fontSize || 18) * ratio), 12, 36);
      const el = $('pageFlash');
      if (el) { el.textContent = `字号 ${fs}px`; el.classList.add('show'); }
      return;
    }
    const pair = this.type === 'pdf' ? $('pdfPages') : $('comicPages');
    if (!pair) return;
    pair.style.transform = `scale(${ratio.toFixed(3)})`;
    if (this.type === 'pdf') $('pdfZoomVal').textContent = `${Math.round(this.zoom * ratio * 100)}%`;
  }
  endPinch(ratio) {
    if (this.type === 'reflowable') {
      const cur = Number(this.settings.fontSize) || 18;
      const next = clamp(Math.round(cur * ratio), 12, 36);
      const el = $('pageFlash');
      if (el) { el.textContent = `字号 ${next}px`; el.classList.add('show'); clearTimeout(this._flashTimer); this._flashTimer = setTimeout(() => el.classList.remove('show'), 900); }
      if (next !== cur) this.ctx.saveSettings?.({ fontSize: next });
      return;
    }
    const pair = this.type === 'pdf' ? $('pdfPages') : $('comicPages');
    if (pair) { pair.classList.remove('pinching', 'dragging'); pair.style.transform = ''; }
    if (this.type === 'pdf') {
      if (Math.abs(ratio - 1) > 0.02) {
        this._pdfFit = false;
        this.zoom = clamp(this.zoom * ratio, 0.5, 3);
        this.renderPdfPageNow();
      } else {
        $('pdfZoomVal').textContent = `${Math.round(this.zoom * 100)}%`;
      }
    } else if (this.type === 'comic') {
      if (ratio > 1.22) $('comicStage').classList.add('zoomed');
      else if (ratio < 0.82) $('comicStage').classList.remove('zoomed');
    }
  }
  togglePdfZoom() {
    if (!this.pdfDoc) return;
    if (this._pdfFit) { this._pdfFit = false; this.zoom = clamp(this.zoom * 1.6, 0.5, 3); }
    else { this._pdfFit = true; }
    this.renderPdfPageNow();
  }
  async _zoomPdfWithWheel(deltaY) {
    if (this.type !== 'pdf' || !this.pdfDoc || this.pdfRendering) return;
    const scroller = $('pdfScroll');
    const oldW = Math.max(1, scroller.scrollWidth), oldH = Math.max(1, scroller.scrollHeight);
    const rx = clamp((scroller.scrollLeft + scroller.clientWidth / 2) / oldW, 0, 1);
    const ry = clamp((scroller.scrollTop + scroller.clientHeight / 2) / oldH, 0, 1);
    const factor = e2 => e2 < 0 ? 1.1 : 0.9;
    this._pdfFit = false;
    this.zoom = clamp(this.zoom * factor(deltaY), 0.5, 3);
    await this.renderPdfPageNow();
    requestAnimationFrame(() => {
      scroller.scrollLeft = Math.max(0, scroller.scrollWidth * rx - scroller.clientWidth / 2);
      scroller.scrollTop = Math.max(0, scroller.scrollHeight * ry - scroller.clientHeight / 2);
    });
  }
  _applyComicZoom(scale) {
    const stage = $('comicStage'), pair = $('comicPages');
    if (!stage || !pair) return;
    const next = clamp(Number(scale) || 1, 1, 4);
    this._comicZoom = next;
    if (next <= 1.001) {
      this._comicZoom = 1;
      stage.classList.remove('zoomed');
      stage.style.overflow = '';
      pair.style.transform = '';
      pair.style.transformOrigin = '';
    } else {
      stage.classList.add('zoomed');
      stage.style.overflow = 'auto';
      pair.style.transformOrigin = 'top left';
      pair.style.transform = `scale(${next.toFixed(3)})`;
    }
  }

  onKeyDown(e) {
    // 快捷键录制模式：捕获下一次按键
    if (this._shortcutCapture) {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        this._shortcutCapture = null;
        this.renderShortcuts();
        return;
      }
      const action = this._shortcutCapture;
      const combo = comboFromEvent(e);
      if (!combo || ['ctrl+z', 'alt+arrowleft', 'escape'].includes(combo)) {
        this.ctx.toast?.('该组合键已被系统占用，请换一个', true);
        return;
      }
      const custom = { ...(this.settings.shortcuts || {}) };
      const defs = this.getShortcutMap();
      for (const [act, key] of Object.entries(defs)) {
        if (key === combo && act !== action) custom[act] = '';
      }
      custom[action] = combo;
      this._shortcutCapture = null;
      this._saveShortcuts(custom);
      return;
    }
    if (e.key === 'Escape') {
      // 模态层置于最上层：先只关闭它，不顺手退出沉浸、停止朗读或翻动背后的书页。
      if (!$('helpModal').hidden) {
        this._shortcutCapture = null;
        $('helpModal').hidden = true;
        return;
      }
      if (!$('confirmModal').hidden) {
        $('confirmModal').hidden = true;
        this._confirmFn = null;
        return;
      }
      if (!$('noteModal').hidden) { this.closeNoteModal(); return; }
      if (!$('imageLightbox').hidden) { this.closeLightbox(); return; }
      if (this.ttsActive) this.stopTts();
      $('sideDrawer').hidden = true;
      this.toggleSettings(false);
      $('selectionToolbar').hidden = true;
      this.closeHighlightPopover();
      this.closeFootnote();
      this.closeDictPopover();
      if (document.body.classList.contains('immersive')) this.toggleImmersive();
      return;
    }
    // 有弹窗时暂停阅读快捷键；尤其避免在帮助 / 笔记 / 确认框上按空格或方向键时翻到背后的书页。
    if ([...document.querySelectorAll('.modal-overlay')].some(el => !el.hidden)) return;
    if (e.target?.matches?.('input, textarea, select, [contenteditable="true"]')) return;
    if ((e.ctrlKey || e.metaKey) && (e.key === 'z' || e.key === 'Z')) {
      if (this.deletedStack.length) { e.preventDefault(); this.undoDelete(); }
      return;
    }
    if (e.altKey && e.key === 'ArrowLeft') {
      e.preventDefault();
      if (this.navHistory.length) this.goBack();
      return;
    }
    if (e.code === 'Space') {
      e.preventDefault();
      if (this.type === 'reflowable' && this.settings.viewMode === 'paginated') this.turnPage(e.shiftKey ? -1 : 1);
      else if (this.type === 'reflowable') this.toggleAutoScroll();
      else this.turnPage(e.shiftKey ? -1 : 1);
      return;
    }
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'PageUp' || e.key === 'PageDown') {
      if (this.type === 'reflowable' && this.settings.viewMode === 'scroll') {
        e.preventDefault();
        const dir = (e.key === 'ArrowUp' || e.key === 'PageUp') ? -1 : 1;
        const vp = $('chapterViewport');
        vp.scrollBy({ top: dir * (vp.clientHeight - 60), behavior: 'smooth' });
        return;
      }
    }
    if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
      e.preventDefault();
      if (this.settings.viewMode === 'paginated' && this.type === 'reflowable') this.turnPage(-1);
      else if (this.type === 'reflowable') this.stepChapter(-1);
      else this.turnPage(-1);
      return;
    }
    if (e.key === 'ArrowRight' || e.key === 'PageDown') {
      e.preventDefault();
      if (this.settings.viewMode === 'paginated' && this.type === 'reflowable') this.turnPage(1);
      else if (this.type === 'reflowable') this.stepChapter(1);
      else this.turnPage(1);
      return;
    }
    // 快捷键动作（含默认与自定义映射；方向键 / 空格已在上方按阅读模式处理）
    const combo = comboFromEvent(e);
    if (!combo) return;
    const map = this.getShortcutMap();
    for (const [action, key] of Object.entries(map)) {
      if (key !== combo) continue;
      if (action === 'prevPage' || action === 'nextPage') continue;
      e.preventDefault();
      this.runShortcutAction(action);
      return;
    }
  }

  // ---------- 快捷键自定义 ----------
  getShortcutMap() {
    const defaults = {
      prevPage: 'arrowleft', nextPage: 'arrowright',
      toggleTTS: 't', toggleImmersive: 'f', toggleToc: 'm',
      toggleSearch: 'ctrl+f', toggleNotes: 'n',
      addBookmark: 'b', autoScroll: 'a', fontSizeUp: '+', fontSizeDown: '-',
      themeCycle: 'q', help: '?'
    };
    const custom = this.settings.shortcuts || {};
    for (const [k, v] of Object.entries(custom)) {
      if (v === '') delete defaults[k];
      else if (v) defaults[k] = v;
    }
    return defaults;
  }
  runShortcutAction(action) {
    switch (action) {
      case 'prevPage': this.turnPage(-1); break;
      case 'nextPage': this.turnPage(1); break;
      case 'toggleTTS': this.toggleTts(); break;
      case 'toggleImmersive': this.toggleImmersive(); break;
      case 'toggleToc': this.toggleDrawer('toc'); break;
      case 'toggleSearch': this.toggleDrawer('search'); break;
      case 'toggleNotes': this.toggleDrawer('notes'); break;
      case 'addBookmark': this.addBookmark(); break;
      case 'autoScroll': this.toggleAutoScroll(); break;
      case 'fontSizeUp': this.adjustFontSize(1); break;
      case 'fontSizeDown': this.adjustFontSize(-1); break;
      case 'themeCycle': this.ctx.cycleTheme?.(); break;
      case 'help': $('helpModal').hidden = false; this.renderShortcuts(); break;
    }
  }
  _saveShortcuts(custom) {
    this.settings.shortcuts = custom;
    this.ctx.saveSettings?.({ shortcuts: custom });
    this.renderShortcuts();
    this.ctx.toast?.('快捷键已更新');
  }
  renderShortcuts() {
    const box = $('shortcutConfig');
    if (!box) return;
    const labels = {
      prevPage: '上一页 / 上一章', nextPage: '下一页 / 下一章',
      toggleTTS: '朗读 / 暂停', toggleImmersive: '沉浸阅读', toggleToc: '目录',
      toggleSearch: '书内搜索', toggleNotes: '笔记面板', addBookmark: '添加书签',
      autoScroll: '自动滚屏', fontSizeUp: '放大字号', fontSizeDown: '缩小字号',
      themeCycle: '切换主题', help: '快捷键帮助'
    };
    const map = this.getShortcutMap();
    box.innerHTML = Object.entries(labels).map(([action, label]) => {
      const key = map[action] ?? '';
      return `<div class="shortcut-row"><span>${label}</span><button class="shortcut-key" data-action="${action}">${key ? formatCombo(key) : '未设置'}</button></div>`;
    }).join('');
    box.querySelectorAll('.shortcut-key').forEach(btn => {
      btn.onclick = () => {
        this._shortcutCapture = btn.dataset.action;
        box.querySelectorAll('.shortcut-key').forEach(b => { b.classList.remove('recording'); if (b === btn) { b.classList.add('recording'); b.textContent = '按下新键…'; } });
      };
    });
    const resetBtn = $('resetShortcutsBtn');
    if (resetBtn) resetBtn.onclick = () => this._saveShortcuts({});
  }

  // ---------- 常用交互 ----------
  adjustFontSize(delta) {
    if (this.type !== 'reflowable' || !this.ctx.saveSettings) return;
    const next = clamp((this.settings.fontSize || 18) + delta, 12, 36);
    if (next !== this.settings.fontSize) this.ctx.saveSettings({ fontSize: next });
  }
  _jumpProgressRatio(ratio) {
    ratio = clamp(Number(ratio) || 0, 0, 1);
    this.pushHistory();
    if (this.type === 'reflowable') {
      const counts = this._bookPageCounts;
      const total = counts ? counts.reduce((sum, n) => sum + n, 0) : 0;
      if (!counts || !total) {
        this.loadChapter(Math.round(ratio * Math.max(0, this.book.chapters.length - 1)), { scrollRatio: ratio });
        return;
      }
      let target = clamp(Math.round(ratio * (total - 1)), 0, total - 1);
      let chapter = 0;
      while (chapter < counts.length - 1 && target >= counts[chapter]) target -= counts[chapter++];
      const pages = Math.max(1, counts[chapter] || 1);
      if (this.settings.viewMode === 'paginated') this.loadChapter(chapter, { page: target });
      else this.loadChapter(chapter, { scrollRatio: pages > 1 ? target / (pages - 1) : 0 });
    } else {
      this.goToPage(Math.round(ratio * Math.max(0, this.book.pageCount - 1)) + 1);
    }
  }
  onWheel(e) {
    if (this.autoScroll && e.currentTarget === $('chapterViewport')) this.stopAutoScroll();
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      if (this.type === 'pdf') { void this._zoomPdfWithWheel(e.deltaY); return; }
      if (this.type === 'comic') {
        const next = clamp((this._comicZoom || 1) * (e.deltaY < 0 ? 1.12 : 0.89), 1, 4);
        this._applyComicZoom(next);
        return;
      }
      this.adjustFontSize(e.deltaY < 0 ? 1 : -1);
      return;
    }
    if (!this.isPagedTurn()) return;
    const target = e.currentTarget;
    const canScroll = target.scrollHeight > target.clientHeight + 4;
    const atBottom = target.scrollTop >= target.scrollHeight - target.clientHeight - 2;
    const atTop = target.scrollTop <= 2;
    if (canScroll && ((e.deltaY > 0 && !atBottom) || (e.deltaY < 0 && !atTop))) return;
    if (Math.abs(e.deltaY) < 2) return;
    e.preventDefault();
    // 动画进行中直接忽略滚轮连发，避免触控板惯性一次滑翻多页
    if (this._turning) return;
    // 累积式判定：触控板小幅连续滑动攒够一页才翻，鼠标一格即一页
    this._wheelAcc = (this._wheelAcc || 0) + e.deltaY;
    const now = performance.now();
    if (now - (this._wheelTs || 0) < 110 || Math.abs(this._wheelAcc) < 28) return;
    const dir = this._wheelAcc > 0 ? 1 : -1;
    this._wheelAcc = 0;
    this._wheelTs = now;
    this.turnPage(dir);
  }

  // ---------- 翻页动效（60fps GPU 复合层引擎：仿真卷页 / 左右滑动 / 淡入 / 无动画） ----------
  get pageEffect() {
    const v = this.settings.pageEffect || 'flip';
    return ['flip', 'fade', 'slide', 'none'].includes(v) ? v : 'flip';
  }
  isPagedTurn() {
    if (this.type === 'reflowable') return this.settings.viewMode === 'paginated';
    if (this.type === 'pdf') return this._pdfFlow() !== 'continuous';
    if (this.type === 'comic') return this._comicFlow() !== 'continuous';
    return true;
  }
  currentPageLabel() {
    if (this.type === 'reflowable' && this.settings.viewMode === 'paginated')
      return `第 ${this.paginatedPage + 1} / ${this.paginatedTotal} ${this.isSpread() ? '跨页' : '页'}`;
    if (this.type === 'pdf' || this.type === 'comic') return this.pageLabel();
    return '';
  }
  showPageFlash() {
    const el = $('pageFlash');
    if (!el) return;
    const label = this.currentPageLabel();
    if (!label) return;
    el.textContent = label;
    el.classList.add('show');
    clearTimeout(this._flashTimer);
    this._flashTimer = setTimeout(() => el.classList.remove('show'), 950);
  }
  // 是否已经到头：避免到边界时空播一次翻页动画
  canTurn(delta) {
    if (this.type === 'reflowable') {
      if (this.settings.viewMode !== 'paginated') return true;
      const next = this.paginatedPage + delta;
      if (next >= 0 && next < this.paginatedTotal) return true;
      const ch = this.chapterIndex + (delta > 0 ? 1 : -1);
      return ch >= 0 && ch < this.book.chapters.length;
    }
    return this.pageStep(delta) !== this.page;
  }
  edgeFeedback(delta) {
    const stage = $('readerStage');
    if (stage) {
      stage.classList.remove('edge-bump-prev', 'edge-bump-next');
      void stage.offsetWidth;
      stage.classList.add(delta > 0 ? 'edge-bump-next' : 'edge-bump-prev');
      setTimeout(() => stage.classList.remove('edge-bump-prev', 'edge-bump-next'), 320);
    }
    const el = $('pageFlash');
    if (el) {
      el.textContent = delta > 0 ? '已经到最后一页' : '已经是第一页';
      el.classList.add('show');
      clearTimeout(this._flashTimer);
      this._flashTimer = setTimeout(() => el.classList.remove('show'), 1100);
    }
  }
  turnPage(delta, opts = {}) {
    // 连续快速点击翻页：立即结束上一帧残余过渡，避免“吞点击”卡手
    if (this._turning) {
      if (this.type === 'pdf' && this.pdfRendering) {
        this._queuedTurnDelta = delta;
        return;
      }
      this._cancelActiveTurnAnim?.();
    }
    // 上下滑动（连续滚动）模式直接平滑滚动
    if (!this.isPagedTurn()) { this._commitTurn(delta); return; }
    if (!this.canTurn(delta)) { this.edgeFeedback(delta); return; }
    if (opts.activeCurl) {
      void this._completeInteractiveCurl(delta, opts.activeCurl, opts.speed || 0);
      return;
    }
    if (opts.activeSlide) {
      void this._completeInteractiveSlide(delta, opts.activeSlide, opts.speed || 0);
      return;
    }
    const effect = this.pageEffect;
    if (effect === 'none') {
      const vp = $('chapterViewport');
      vp?.classList.add('no-page-transition');
      this._commitTurn(delta);
      if (vp) requestAnimationFrame(() => requestAnimationFrame(() => vp.classList.remove('no-page-transition')));
      this.showPageFlash();
      return;
    }
    if (effect === 'slide') {
      void this._slideTurn(delta, opts.dragOffset || 0);
      return;
    }
    void this._animateTurn(delta, effect);
  }
  // 真正改变页状态；返回异步章节/PDF 加载 Promise（可能为 null）
  _commitTurn(delta) {
    if (this.type === 'reflowable' && this.settings.viewMode === 'paginated') {
      this.paginateStep(delta);
      return this._lastChapterLoad || null;
    }
    if (this.type === 'reflowable') {
      const vp = $('chapterViewport');
      vp.scrollBy({ top: delta * (vp.clientHeight - 60), behavior: 'smooth' });
      return null;
    }
    return this.goToPage(this.pageStep(delta));
  }
  async _animateTurn(delta, effect) {
    if (effect === 'flip') {
      let handled = false;
      try { handled = await this._flipTurn(delta); } catch (err) { console.warn('翻页动画异常', err); handled = false; }
      if (handled) return;
    }
    await this._fadeTurn(delta);
  }
  _runTurnRaf(from, to, duration, easeFn, onFrame) {
    return new Promise((resolve) => {
      const start = performance.now();
      let rafId = 0;
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        if (rafId) cancelAnimationFrame(rafId);
        if (this._activeRafAbort === finish) this._activeRafAbort = null;
        resolve();
      };
      this._activeRafAbort = finish;
      const tick = (now) => {
        if (done) return;
        const t = Math.min(1, Math.max(0, (now - start) / Math.max(16, duration)));
        const v = from + (to - from) * easeFn(t);
        onFrame(v, t);
        if (t < 1) rafId = requestAnimationFrame(tick);
        else finish();
      };
      rafId = requestAnimationFrame(tick);
    });
  }
  _cancelActiveTurnAnim() {
    if (this._activeRafAbort) {
      const fn = this._activeRafAbort;
      this._activeRafAbort = null;
      fn();
    }
    if (this._activeTurnCleanup) {
      const clean = this._activeTurnCleanup;
      this._activeTurnCleanup = null;
      clean();
    }
    this._turning = false;
  }
  // 淡入淡出：轻快过渡
  async _fadeTurn(delta) {
    const layer = $('pageTurnLayer');
    const fade = $('ptFade');
    if (!layer || !fade) { this._commitTurn(delta); this.showPageFlash(); return; }
    this._turning = true;
    const half = 120;
    layer.hidden = false;
    layer.className = 'page-turn-layer fade-mode';
    layer.style.setProperty('--pt-duration', `${half}ms`);
    const cleanup = () => {
      layer.hidden = true;
      layer.className = 'page-turn-layer';
      layer.style.removeProperty('--pt-duration');
    };
    this._activeTurnCleanup = cleanup;
    try {
      void layer.offsetWidth;
      layer.classList.add('fading');
      await new Promise(r => setTimeout(r, half));
      await Promise.race([
        Promise.resolve(this._commitTurn(delta)).catch(() => null),
        new Promise(r => setTimeout(r, 140))
      ]);
      layer.classList.add('reveal');
      await new Promise(r => setTimeout(r, half + 10));
    } finally {
      if (this._activeTurnCleanup === cleanup) this._activeTurnCleanup = null;
      cleanup();
      this._turning = false;
      this.showPageFlash();
      this._drainQueuedTurn();
    }
  }
  _drainQueuedTurn() {
    if (this._queuedTurnDelta) {
      const d = this._queuedTurnDelta;
      this._queuedTurnDelta = 0;
      requestAnimationFrame(() => this.turnPage(d));
    }
  }

  // ---------- 快照工具：单次轻量克隆 + 超长网文章节尾部节点自动裁剪 ----------
  _cloneChapterUpToRight(content, maxRightPx) {
    const pruneChildren = (host) => {
      const kids = host.children;
      const n = kids.length;
      if (n <= 48) return null;
      let lo = 0, hi = n - 1, cut = n;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const r = kids[mid].getBoundingClientRect();
        if (r.width === 0 && r.height === 0) {
          lo = mid + 1;
          continue;
        }
        if (r.left > maxRightPx) {
          cut = mid;
          hi = mid - 1;
        } else {
          lo = mid + 1;
        }
      }
      const limit = Math.min(n, cut + 5);
      if (limit >= n - 6) return null;
      const copy = host.cloneNode(false);
      for (let i = 0; i < limit; i++) copy.appendChild(kids[i].cloneNode(true));
      return copy;
    };
    const direct = pruneChildren(content);
    if (direct) return direct;
    // 兼容单层 <section>/<div class="chapter"> 包裹全章几百个 <p> 的 EPUB 结构
    if (content.children.length <= 3) {
      for (let i = 0; i < content.children.length; i++) {
        const child = content.children[i];
        if (child.children.length > 48) {
          const prunedChild = pruneChildren(child);
          if (prunedChild) {
            const outer = content.cloneNode(false);
            for (let j = 0; j < content.children.length; j++) {
              outer.appendChild(j === i ? prunedChild : content.children[j].cloneNode(true));
            }
            return outer;
          }
        }
      }
    }
    return content.cloneNode(true);
  }
  _snapshotMediaPage(el, type) {
    if (!el) return null;
    if (type === 'pdf' && el.tagName === 'CANVAS' && el.width && el.height) {
      const c = document.createElement('canvas');
      c.width = el.width;
      c.height = el.height;
      c.getContext('2d').drawImage(el, 0, 0);
      return c;
    }
    if (el.tagName === 'IMG') {
      const img = document.createElement('img');
      img.src = el.currentSrc || el.src || '';
      img.alt = '';
      img.draggable = false;
      return img;
    }
    return null;
  }
  // 捕获整张物理书页视口（含上下左右页边距、书页底色、页眉页脚与版心内容），消除只有中间小框在动的割裂感
  _captureCurrentTurnSnapshot(layer) {
    const layerRect = layer.getBoundingClientRect();
    if (this.type === 'reflowable') {
      if (this.settings.viewMode !== 'paginated') return null;
      const vpEl = $('chapterViewport');
      const clip = $('pageClip');
      const content = $('chapterContent');
      if (!vpEl || !clip || !content || !content.children.length) return null;
      const vpRect = vpEl.getBoundingClientRect();
      const clipRect = clip.getBoundingClientRect();
      const fullW = vpRect.width;
      const fullH = vpRect.height;
      if (fullW < 40 || fullH < 40 || clipRect.width < 30 || clipRect.height < 30) return null;
      const css = getComputedStyle(document.documentElement);
      const W = parseFloat(css.getPropertyValue('--page-width')) || clipRect.width;
      const G = parseFloat(css.getPropertyValue('--page-gap')) || 0;
      const spread = this.isSpread();
      const baseCol = spread ? this.paginatedPage * 2 : this.paginatedPage;

      const page = document.createElement('div');
      page.className = 'pt-page';
      page.style.cssText = `width:${fullW}px;height:${fullH}px;`;

      // 把当前页顶部的章节页眉与底部的页码页脚一并印到整页纸面上，随纸张一起翻走
      const headEl = $('pageRunningHead');
      if (headEl && headEl.textContent) {
        const hr = headEl.getBoundingClientRect();
        const hc = headEl.cloneNode(true);
        hc.removeAttribute('id');
        hc.style.cssText = `display:block;position:absolute;left:${hr.left - vpRect.left}px;top:${hr.top - vpRect.top}px;width:${hr.width}px;font-size:11px;line-height:1.2;color:var(--faint);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-variant-numeric:tabular-nums;`;
        page.appendChild(hc);
      }
      const footEl = $('pageRunningFoot');
      if (footEl) {
        const fr = footEl.getBoundingClientRect();
        const fc = footEl.cloneNode(true);
        fc.removeAttribute('id');
        fc.querySelectorAll('[id]').forEach(n => n.removeAttribute('id'));
        fc.style.cssText = `display:flex;align-items:center;justify-content:space-between;gap:12px;position:absolute;left:${fr.left - vpRect.left}px;top:${fr.top - vpRect.top}px;width:${fr.width}px;font-size:11px;line-height:1.2;color:var(--faint);font-variant-numeric:tabular-nums;`;
        page.appendChild(fc);
      }

      const clipBox = document.createElement('div');
      clipBox.style.cssText = `position:absolute;left:${clipRect.left - vpRect.left}px;top:${clipRect.top - vpRect.top}px;width:${clipRect.width}px;height:${clipRect.height}px;overflow:hidden;`;
      const inner = document.createElement('div');
      inner.className = 'pt-content chapter-viewport paginated';
      const clone = this._cloneChapterUpToRight(content, clipRect.right + W + 48);
      clone.removeAttribute('id');
      clone.removeAttribute('style');
      clone.style.transition = 'none';
      const maxCols = Math.max(1, Math.min(this.columnCount || 1, baseCol + (spread ? 3 : 2)));
      clone.style.setProperty('--column-count', String(maxCols));
      clone.style.setProperty('--columns-width', `${maxCols * W + Math.max(0, maxCols - 1) * G}px`);
      clone.style.transform = `translate3d(-${(baseCol * (W + G)).toFixed(2)}px, 0, 0)`;
      inner.appendChild(clone);
      clipBox.appendChild(inner);
      page.appendChild(clipBox);

      if (spread) {
        const spine = document.createElement('div');
        spine.className = 'pt-spread-spine';
        const spineX = (clipRect.left - vpRect.left) + W + G / 2;
        spine.style.cssText = `left:${spineX}px;width:${G + 28}px;`;
        page.appendChild(spine);
      }
      return {
        left: vpRect.left - layerRect.left,
        top: vpRect.top - layerRect.top,
        width: fullW,
        height: fullH,
        screenMidY: vpRect.top + fullH / 2,
        pageEl: page
      };
    }
    if (this.type === 'pdf' || this.type === 'comic') {
      const type = this.type;
      if (type === 'pdf' && !this.pdfDoc) return null;
      if (type === 'comic' && !this.book?.pages?.length) return null;
      const hostEl = type === 'pdf' ? $('pdfScroll') : $('comicStage');
      const elA = type === 'pdf' ? $('pdfCanvas') : $('comicImage');
      const elB = type === 'pdf' ? $('pdfCanvas2') : $('comicImage2');
      if (!hostEl) return null;
      const hostRect = hostEl.getBoundingClientRect();
      if (hostRect.width < 40 || hostRect.height < 40) return null;
      const vL = hostRect.left - layerRect.left;
      const vT = hostRect.top - layerRect.top;
      const vpW = hostRect.width;
      const vpH = hostRect.height;
      const rectOf = (el) => {
        if (!el || el.hidden) return null;
        const r = el.getBoundingClientRect();
        if (r.width < 24 || r.height < 24) return null;
        return { left: r.left - layerRect.left, top: r.top - layerRect.top, width: r.width, height: r.height };
      };
      const rA = rectOf(elA);
      if (!rA) return null;
      const hasSecond = this.isSpread() && elB && !elB.hidden;
      const rB = hasSecond ? rectOf(elB) : null;
      const oldA = this._snapshotMediaPage(elA, type);
      const oldB = rB ? this._snapshotMediaPage(elB, type) : null;
      if (!oldA) return null;

      const page = document.createElement('div');
      page.className = 'pt-page';
      page.style.cssText = `width:${vpW}px;height:${vpH}px;`;
      const place = (node, r) => {
        const slot = document.createElement('div');
        slot.style.cssText = `position:absolute;left:${r.left - vL}px;top:${r.top - vT}px;width:${r.width}px;height:${r.height}px;overflow:hidden;box-shadow:var(--shadow-md);`;
        node.style.cssText = `display:block;width:100%;height:100%;object-fit:contain;${type === 'pdf' ? 'background:#fff;' : ''}`;
        slot.appendChild(node);
        page.appendChild(slot);
      };
      place(oldA, rA);
      if (rB && oldB) place(oldB, rB);
      return {
        left: vL,
        top: vT,
        width: vpW,
        height: vpH,
        screenMidY: hostRect.top + vpH / 2,
        pageEl: page
      };
    }
    return null;
  }

  // ---------- GPU 2D 仿真卷页（单快照 + 纯 translate3d/scaleX/opacity 合成，支持实时跟手） ----------
  _mountCurlScene(layer, snap, dir) {
    const { left, top, width: W, height: H, screenMidY, pageEl } = snap;
    const stage = document.createElement('div');
    stage.className = `pt-curl-stage ${dir > 0 ? 'dir-next' : 'dir-prev'}`;
    stage.style.cssText = `left:${left}px;top:${top}px;width:${W}px;height:${H}px;`;

    const oldClip = document.createElement('div');
    oldClip.className = 'pt-curl-old-clip';
    const oldInner = document.createElement('div');
    oldInner.className = 'pt-curl-old-inner';
    oldInner.appendChild(pageEl);
    const frontShade = document.createElement('div');
    frontShade.className = 'pt-curl-front-shade';
    oldInner.appendChild(frontShade);
    oldClip.appendChild(oldInner);

    const underShadow = document.createElement('div');
    underShadow.className = 'pt-curl-under-shadow';

    const maxFlapW = Math.max(28, Math.ceil(W * 0.46));
    const flapWrap = document.createElement('div');
    flapWrap.className = 'pt-curl-flap-wrap';
    flapWrap.style.width = `${maxFlapW}px`;
    const flap = document.createElement('div');
    flap.className = 'pt-curl-flap';
    const cylinder = document.createElement('div');
    cylinder.className = 'pt-curl-cylinder';
    flap.appendChild(cylinder);
    flapWrap.appendChild(flap);

    stage.appendChild(oldClip);
    stage.appendChild(underShadow);
    stage.appendChild(flapWrap);
    layer.appendChild(stage);

    const scene = {
      layer, stage, oldClip, oldInner, frontShade, underShadow, flapWrap,
      width: W, height: H, maxFlapW, dir, screenMidY, progress: 0, tilt: 0
    };
    this._setCurlProgress(scene, 0.001, 0);
    return scene;
  }
  _setCurlProgress(scene, rawP, tiltDeg = 0) {
    const p = clamp(rawP, 0, 1);
    scene.progress = p;
    scene.tilt = tiltDeg;
    const { width: W, maxFlapW, dir, oldClip, oldInner, frontShade, underShadow, flapWrap } = scene;
    const foldX = dir > 0 ? W * (1 - p) : W * p;
    const clipShift = dir > 0 ? (foldX - W) : foldX;
    oldClip.style.transform = `translate3d(${clipShift.toFixed(2)}px, 0, 0)`;
    oldInner.style.transform = `translate3d(${(-clipShift).toFixed(2)}px, 0, 0)`;

    const env = Math.sin(Math.PI * Math.pow(p, 0.82));
    const flapW = Math.max(1.5, W * env * 0.44);
    const scaleX = clamp(flapW / maxFlapW, 0.008, 1);
    flapWrap.style.transform = `translate3d(${(foldX - maxFlapW).toFixed(2)}px, 0, 0) rotate(${tiltDeg.toFixed(2)}deg) scaleX(${scaleX.toFixed(3)})`;
    flapWrap.style.opacity = p <= 0.003 || p >= 0.997 ? '0' : Math.min(1, env * 4.2).toFixed(3);

    underShadow.style.transform = `translate3d(${foldX.toFixed(2)}px, 0, 0) rotate(${(tiltDeg * 0.55).toFixed(2)}deg)`;
    underShadow.style.opacity = (env * 0.92).toFixed(3);

    const shadeX = dir > 0 ? (foldX - 64) : foldX;
    frontShade.style.transform = `translate3d(${shadeX.toFixed(2)}px, 0, 0)`;
    frontShade.style.opacity = (env * 0.85).toFixed(3);
  }
  // 单指横向拖拽时立即开启实时跟手卷页；文字书同章直接预览真实下一页，PDF 命中位图缓存时直接垫入下一页预览
  _beginInteractiveCurl(dir) {
    const layer = $('pageTurnLayer');
    if (!layer) return null;
    layer.hidden = false;
    layer.className = 'page-turn-layer flip-mode';
    const snap = this._captureCurrentTurnSnapshot(layer);
    if (!snap) {
      layer.hidden = true;
      layer.className = 'page-turn-layer';
      return null;
    }
    const scene = this._mountCurlScene(layer, snap, dir);
    // 文字书同章内：把底层 #chapterContent 暂移到目标栏位并刷新底层页脚，手指掀起书页时直接看到真实下一页与新页码
    this._attachPreviewUnderLayer(scene, dir);
    return scene;
  }
  _attachPreviewUnderLayer(scene, dir) {
    if (this.type === 'reflowable' && this.settings.viewMode === 'paginated') {
      const next = this.paginatedPage + dir;
      if (next >= 0 && next < this.paginatedTotal) {
        const vpEl = $('chapterViewport');
        const content = $('chapterContent');
        const { gap, pageWidth, spread } = this.getPageMetrics();
        const peekOffset = next * (pageWidth + gap) * (spread ? 2 : 1);
        vpEl.classList.add('no-page-transition');
        content.style.transform = `translate3d(-${peekOffset}px, 0, 0)`;
        this._updateRunningChrome(next);
        scene.peekedReflow = true;
        scene.underParallaxEl = vpEl;
      }
    } else if (this.type === 'pdf' && !this.isSpread()) {
      const targetPage = this.pageStep(dir);
      const cached = this._getCachedPdfBitmap(targetPage);
      if (cached) {
        const under = document.createElement('div');
        under.className = 'pt-curl-under';
        under.style.cssText = 'display:flex;align-items:center;justify-content:center;padding:10px 6px;';
        const cv = document.createElement('canvas');
        cv.width = cached.width;
        cv.height = cached.height;
        cv.style.cssText = 'display:block;max-width:100%;max-height:100%;width:auto;height:auto;box-shadow:var(--shadow-md);background:#fff;';
        cv.getContext('2d').drawImage(cached, 0, 0);
        under.appendChild(cv);
        scene.stage.insertBefore(under, scene.stage.firstChild);
        scene.underParallaxEl = under;
      }
    } else if (this.type === 'comic' && !this.isSpread()) {
      const targetPage = this.pageStep(dir);
      const url = this.book?.pages?.[targetPage - 1]?.url;
      if (url) {
        const under = document.createElement('div');
        under.className = 'pt-curl-under';
        under.style.cssText = 'display:flex;align-items:center;justify-content:center;padding:8px;';
        const img = document.createElement('img');
        img.src = url;
        img.alt = '';
        img.style.cssText = 'display:block;max-width:100%;max-height:100%;object-fit:contain;box-shadow:var(--shadow-md);';
        under.appendChild(img);
        scene.stage.insertBefore(under, scene.stage.firstChild);
        scene.underParallaxEl = under;
      }
    }
  }
  _teardownInteractiveCurl(scene) {
    if (!scene) return;
    try { scene.stage?.remove(); } catch { /* ignore */ }
    if (scene.layer) {
      scene.layer.hidden = true;
      scene.layer.className = 'page-turn-layer';
    }
    if (scene.peekedReflow) {
      const vpEl = $('chapterViewport');
      this.updatePagination();
      if (vpEl) requestAnimationFrame(() => vpEl.classList.remove('no-page-transition'));
    }
  }
  async _cancelInteractiveCurl(scene) {
    this._turning = true;
    const startP = scene.progress;
    const startTilt = scene.tilt || 0;
    const cleanup = () => this._teardownInteractiveCurl(scene);
    this._activeTurnCleanup = cleanup;
    try {
      await this._runTurnRaf(startP, 0, Math.max(95, Math.round(180 * startP)), CURL_OUT_EASE, (p, t) => {
        this._setCurlProgress(scene, p, startTilt * (1 - t));
      });
    } finally {
      if (this._activeTurnCleanup === cleanup) this._activeTurnCleanup = null;
      cleanup();
      this._turning = false;
    }
  }
  async _completeInteractiveCurl(delta, scene, speed = 0) {
    this._turning = true;
    const vpEl = this.type === 'reflowable' ? $('chapterViewport') : null;
    vpEl?.classList.add('no-page-transition');
    const cleanup = () => {
      try { scene.stage?.remove(); } catch { /* ignore */ }
      if (scene.layer) { scene.layer.hidden = true; scene.layer.className = 'page-turn-layer'; }
      if (vpEl) requestAnimationFrame(() => vpEl.classList.remove('no-page-transition'));
    };
    this._activeTurnCleanup = cleanup;
    let committed = false;
    try {
      scene.peekedReflow = false;
      const load = Promise.resolve(this._commitTurn(delta)).catch(() => null);
      committed = true;
      const startP = scene.progress;
      const startTilt = scene.tilt || 0;
      const boost = speed > 0.9 ? 0.72 : 1;
      const remainMs = clamp(Math.round(250 * (1 - startP) * boost), 95, 240);
      await Promise.all([
        this._runTurnRaf(startP, 1, remainMs, CURL_OUT_EASE, (p, t) => {
          this._setCurlProgress(scene, p, startTilt * (1 - t));
        }),
        Promise.race([load, new Promise(r => setTimeout(r, 260))])
      ]);
    } finally {
      if (this._activeTurnCleanup === cleanup) this._activeTurnCleanup = null;
      cleanup();
      this._turning = false;
      if (committed) this.showPageFlash();
      this._drainQueuedTurn();
    }
  }
  async _flipTurn(delta) {
    if (this._turning) return true;
    const layer = $('pageTurnLayer');
    if (!layer) return false;
    layer.hidden = false;
    layer.className = 'page-turn-layer flip-mode';
    const snap = this._captureCurrentTurnSnapshot(layer);
    if (!snap) {
      layer.hidden = true;
      layer.className = 'page-turn-layer';
      return false;
    }
    const scene = this._mountCurlScene(layer, snap, delta);
    const vpEl = this.type === 'reflowable' ? $('chapterViewport') : null;
    vpEl?.classList.add('no-page-transition');
    this._turning = true;
    const cleanup = () => {
      try { scene.stage?.remove(); } catch { /* ignore */ }
      layer.hidden = true;
      layer.className = 'page-turn-layer';
      if (vpEl) requestAnimationFrame(() => vpEl.classList.remove('no-page-transition'));
    };
    this._activeTurnCleanup = cleanup;
    let committed = false;
    try {
      // 立即提交翻页并在首帧同步启动 GPU 卷页动画（不再像旧版那样先卡等 900ms 才开始动！）
      const load = Promise.resolve(this._commitTurn(delta)).catch(() => null);
      committed = true;
      const duration = this.isSpread() ? 310 : 265;
      await Promise.all([
        this._runTurnRaf(0, 1, duration, CURL_TAP_EASE, (p) => {
          const arcTilt = Math.sin(Math.PI * p) * (delta > 0 ? -2.2 : 2.2);
          this._setCurlProgress(scene, p, arcTilt);
        }),
        Promise.race([load, new Promise(r => setTimeout(r, 280))])
      ]);
    } catch (err) {
      console.warn('翻页动画异常', err);
    } finally {
      if (this._activeTurnCleanup === cleanup) this._activeTurnCleanup = null;
      cleanup();
      this._turning = false;
      if (committed) this.showPageFlash();
      this._drainQueuedTurn();
    }
    return committed;
  }

  // ---------- GPU 整页左右覆盖滑动（整张书页带阴影滑出 + 底层新页微视差同步滑入，支持实时跟手与点击） ----------
  _beginInteractiveSlide(dir) {
    const layer = $('pageTurnLayer');
    if (!layer) return null;
    layer.hidden = false;
    layer.className = 'page-turn-layer slide-mode';
    const snap = this._captureCurrentTurnSnapshot(layer);
    if (!snap) {
      layer.hidden = true;
      layer.className = 'page-turn-layer';
      return null;
    }
    const { left, top, width: W, height: H, pageEl } = snap;
    const stage = document.createElement('div');
    stage.className = 'pt-slide-stage';
    stage.style.cssText = `left:${left}px;top:${top}px;width:${W}px;height:${H}px;`;
    const card = document.createElement('div');
    card.className = `pt-slide-card ${dir > 0 ? 'dir-next' : 'dir-prev'}`;
    card.appendChild(pageEl);
    stage.appendChild(card);
    layer.appendChild(stage);
    const scene = { layer, stage, card, width: W, height: H, dir, progress: 0, underParallaxEl: null, peekedReflow: false };
    this._attachPreviewUnderLayer(scene, dir);
    this._setSlideProgress(scene, 0);
    return scene;
  }
  _setSlideProgress(scene, rawP) {
    const p = clamp(rawP, 0, 1);
    scene.progress = p;
    const W = scene.width;
    const sign = scene.dir > 0 ? -1 : 1;
    scene.card.style.transform = `translate3d(${(sign * p * W * 1.04).toFixed(1)}px, 0, 0)`;
    if (scene.underParallaxEl) {
      const underX = -sign * (1 - p) * W * 0.22;
      scene.underParallaxEl.style.transform = Math.abs(underX) < 0.3 ? '' : `translate3d(${underX.toFixed(1)}px, 0, 0)`;
    }
  }
  _teardownInteractiveSlide(scene) {
    if (!scene) return;
    if (scene.underParallaxEl) scene.underParallaxEl.style.transform = '';
    try { scene.stage?.remove(); } catch { /* ignore */ }
    if (scene.layer) {
      scene.layer.hidden = true;
      scene.layer.className = 'page-turn-layer';
    }
    if (scene.peekedReflow) {
      const vpEl = $('chapterViewport');
      this.updatePagination();
      if (vpEl) requestAnimationFrame(() => vpEl.classList.remove('no-page-transition'));
    }
  }
  async _cancelInteractiveSlide(scene) {
    this._turning = true;
    const startP = scene.progress;
    const cleanup = () => this._teardownInteractiveSlide(scene);
    this._activeTurnCleanup = cleanup;
    try {
      await this._runTurnRaf(startP, 0, Math.max(85, Math.round(165 * startP)), CURL_OUT_EASE, (p) => {
        this._setSlideProgress(scene, p);
      });
    } finally {
      if (this._activeTurnCleanup === cleanup) this._activeTurnCleanup = null;
      cleanup();
      this._turning = false;
    }
  }
  async _completeInteractiveSlide(delta, scene, speed = 0) {
    this._turning = true;
    const vpEl = this.type === 'reflowable' ? $('chapterViewport') : null;
    vpEl?.classList.add('no-page-transition');
    const cleanup = () => {
      if (scene.underParallaxEl) scene.underParallaxEl.style.transform = '';
      try { scene.stage?.remove(); } catch { /* ignore */ }
      if (scene.layer) { scene.layer.hidden = true; scene.layer.className = 'page-turn-layer'; }
      if (vpEl) requestAnimationFrame(() => vpEl.classList.remove('no-page-transition'));
    };
    this._activeTurnCleanup = cleanup;
    let committed = false;
    try {
      scene.peekedReflow = false;
      const load = Promise.resolve(this._commitTurn(delta)).catch(() => null);
      committed = true;
      const startP = scene.progress;
      const boost = speed > 0.9 ? 0.72 : 1;
      const remainMs = clamp(Math.round(220 * (1 - startP) * boost), 85, 215);
      await Promise.all([
        this._runTurnRaf(startP, 1, remainMs, CURL_OUT_EASE, (p) => {
          this._setSlideProgress(scene, p);
        }),
        Promise.race([load, new Promise(r => setTimeout(r, 230))])
      ]);
    } finally {
      if (this._activeTurnCleanup === cleanup) this._activeTurnCleanup = null;
      cleanup();
      this._turning = false;
      if (committed) this.showPageFlash();
      this._drainQueuedTurn();
    }
  }
  async _slideTurn(delta, dragOffset = 0) {
    const layer = $('pageTurnLayer');
    if (!layer) { this._commitTurn(delta); this.showPageFlash(); return; }
    layer.hidden = false;
    layer.className = 'page-turn-layer slide-mode';
    const snap = this._captureCurrentTurnSnapshot(layer);
    if (!snap) {
      layer.hidden = true;
      layer.className = 'page-turn-layer';
      this._commitTurn(delta);
      this.showPageFlash();
      return;
    }
    const { left, top, width: W, height: H, pageEl } = snap;
    const stage = document.createElement('div');
    stage.className = 'pt-slide-stage';
    stage.style.cssText = `left:${left}px;top:${top}px;width:${W}px;height:${H}px;`;
    const card = document.createElement('div');
    card.className = `pt-slide-card ${delta > 0 ? 'dir-next' : 'dir-prev'}`;
    card.appendChild(pageEl);
    stage.appendChild(card);
    layer.appendChild(stage);

    const vpEl = this.type === 'reflowable' ? $('chapterViewport') : null;
    const underEl = this.type === 'reflowable' ? vpEl : (this.type === 'pdf' ? $('pdfPages') : $('comicPages'));
    vpEl?.classList.add('no-page-transition');
    const scene = { layer, stage, card, width: W, height: H, dir: delta, progress: 0, underParallaxEl: underEl, peekedReflow: false };
    const startP = clamp(Math.abs(dragOffset) / Math.max(1, W), 0, 0.9);
    this._setSlideProgress(scene, startP);

    this._turning = true;
    const cleanup = () => {
      if (underEl) underEl.style.transform = '';
      try { stage.remove(); } catch { /* ignore */ }
      layer.hidden = true;
      layer.className = 'page-turn-layer';
      if (vpEl) requestAnimationFrame(() => vpEl.classList.remove('no-page-transition'));
    };
    this._activeTurnCleanup = cleanup;
    try {
      const load = Promise.resolve(this._commitTurn(delta)).catch(() => null);
      await Promise.all([
        this._runTurnRaf(startP, 1, Math.max(95, Math.round(220 * (1 - startP))), CURL_OUT_EASE, (p) => {
          this._setSlideProgress(scene, p);
        }),
        Promise.race([load, new Promise(r => setTimeout(r, 240))])
      ]);
    } finally {
      if (this._activeTurnCleanup === cleanup) this._activeTurnCleanup = null;
      cleanup();
      this._turning = false;
      this.showPageFlash();
      this._drainQueuedTurn();
    }
  }
  toggleSettings(force) {
    const drawer = $('settingsDrawer');
    const open = force === undefined ? drawer.hidden : force;
    drawer.hidden = !open;
    $('readerView').classList.toggle('drawer-right-open', open);
    if (open) {
      // 同时只开一个抽屉，避免左右夹住正文
      $('sideDrawer').hidden = true;
      $('readerView').classList.remove('drawer-left-open');
    }
    this.scheduleStageRelayout(0);
    if (!open) this._suppressStageClickUntil = performance.now() + 280;
  }
  scheduleStageRelayout(delay = 80) {
    clearTimeout(this._stageRelayoutTimer);
    this._stageRelayoutTimer = setTimeout(() => {
      if (!$('readerView').hidden && this.book) this.applySettings();
    }, delay);
  }

  // ---------- 抽屉 ----------
  closeDrawer() {
    if ($('sideDrawer').hidden) return;
    $('sideDrawer').hidden = true;
    $('readerView').classList.remove('drawer-left-open');
    this.scheduleStageRelayout(0);
  }
  toggleDrawer(tab) {
    const drawer = $('sideDrawer');
    if (!drawer.hidden && drawer.dataset.activeTab === tab) {
      this.closeDrawer();
    } else {
      drawer.hidden = false;
      $('readerView').classList.add('drawer-left-open');
      $('settingsDrawer').hidden = true;
      $('readerView').classList.remove('drawer-right-open');
      this.scheduleStageRelayout(0);
      this.switchDrawerTab(tab);
    }
  }
  switchDrawerTab(tab) {
    const drawer = $('sideDrawer');
    drawer.dataset.activeTab = tab;
    drawer.hidden = false;
    $('readerView').classList.add('drawer-left-open');
    $('settingsDrawer').hidden = true;
    $('readerView').classList.remove('drawer-right-open');
    document.querySelectorAll('.drawer-tab').forEach(t => t.classList.toggle('active', t.dataset.tab === tab));
    document.querySelectorAll('.drawer-pane').forEach(p => p.classList.toggle('active', p.id === `pane-${tab}`));
    if (tab === 'notes') this.renderNotes();
    else if (tab === 'toc' || tab === 'bookmarks') this.renderDrawer();
    if (tab === 'search') setTimeout(() => $('bookSearchInput').focus(), 30);
  }
  renderDrawer() {
    // 目录
    const toc = $('pane-toc');
    if (this.book.chapters.length > 1) {
      let activeIdx = this.chapterIndex;
      if (this.type !== 'reflowable') {
        for (let i = 0; i < this.book.chapters.length; i++) {
          if ((this.book.chapters[i].spineIndex || 0) + 1 <= this.page) activeIdx = i;
        }
      }
      toc.innerHTML = `<div class="toc-search-row"><input id="tocSearchInput" type="search" placeholder="搜索章节标题…" autocomplete="off" /><span id="tocSearchCount"></span></div><div class="toc-list"></div>`;
      const list = toc.querySelector('.toc-list');
      const draw = (q = '') => {
        const needle = q.trim().toLowerCase();
        const rows = this.book.chapters.map((ch, i) => ({ ch, i })).filter(x => !needle || String(x.ch.title || '').toLowerCase().includes(needle));
        list.innerHTML = rows.length ? rows.map(({ ch, i }) => `<button class="toc-item ${i === activeIdx ? 'active' : ''}" data-index="${i}" style="padding-left:${12 + Math.min(ch.level || 0, 4) * 14}px">${escapeHtml(ch.title)}</button>`).join('') : '<div class="list-empty">没有匹配的章节</div>';
        $('tocSearchCount').textContent = needle ? `${rows.length} / ${this.book.chapters.length}` : `${this.book.chapters.length} 章`;
        list.querySelectorAll('.toc-item').forEach(btn => {
        btn.onclick = () => {
          const idx = Number(btn.dataset.index);
          this.closeDrawer();
          this.pushHistory();
          if (this.type === 'reflowable') this.loadChapter(idx, { scrollRatio: 0, selector: this.book.chapters[idx].selector });
          else this.goToPage((this.book.chapters[idx].spineIndex || 0) + 1);
        };
      });
        if (!needle) requestAnimationFrame(() => list.querySelector('.toc-item.active')?.scrollIntoView({ block: 'center' }));
      };
      draw();
      $('tocSearchInput').oninput = (e) => draw(e.target.value);
    } else {
      toc.innerHTML = '<div class="list-empty">本书暂无分章目录</div>';
    }
    this.renderBookmarks();
    this.renderNotes();
  }
  renderBookmarks() {
    const pane = $('pane-bookmarks');
    const items = this.book.bookmarks || [];
    if (!items.length) { pane.innerHTML = '<div class="list-empty">还没有书签，点击工具栏书签按钮添加</div>'; return; }
    pane.innerHTML = items.slice().reverse().map(b => `
      <div class="saved-item" data-bid="${b.id}">
        <span class="si-color hl-blue"></span>
        <div class="si-title">${escapeHtml(b.title || '书签')}</div>
        ${b.excerpt ? `<div class="si-text">${escapeHtml(b.excerpt)}</div>` : ''}
        <div class="si-footer"><span class="si-meta">${new Date(b.createdAt).toLocaleDateString('zh-CN')}</span>
          <span class="si-actions"><button class="si-del" data-del="${b.id}">删除</button></span></div>
      </div>`).join('');
    pane.querySelectorAll('.saved-item').forEach(el => {
      el.onclick = (e) => {
        if (e.target.closest('button')) return;
        const b = items.find(x => x.id === el.dataset.bid);
        this.jumpToSaved(b);
      };
    });
    pane.querySelectorAll('.si-del').forEach(btn => {
      btn.onclick = (e) => { e.stopPropagation(); this.removeBookmark(btn.dataset.del); };
    });
  }
  _pushDeleted(kind, items) {
    if (!items?.length) return;
    this.deletedStack.push({ kind, items });
    if (this.deletedStack.length > 20) this.deletedStack.shift();
  }
  _allNoteTags() {
    const counts = new Map();
    for (const h of this.book.highlights || []) {
      for (const t of hlTagsOf(h)) counts.set(t, (counts.get(t) || 0) + 1);
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh'))
      .map(([tag, count]) => ({ tag, count }));
  }
  _allHighlightTags() {
    const counts = new Map();
    for (const h of this.book.highlights || []) {
      for (const t of hlTagsOf(h)) counts.set(t, (counts.get(t) || 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([t]) => t);
  }
  _filteredNotes() {
    let list = (this.book.highlights || []).filter(h => h && (h.note || h.text));
    if (this.notesScope === 'notes') list = list.filter(h => h.note);
    if (this.notesScope === 'star') list = list.filter(h => h.starred);
    if (this.notesColor !== 'all') list = list.filter(h => hlColorOf(h) === this.notesColor);
    if (this.notesStyle !== 'all') list = list.filter(h => hlStyleOf(h) === this.notesStyle);
    if (this.notesTag !== 'all') list = list.filter(h => hlTagsOf(h).includes(this.notesTag));
    if (this.notesQuery) {
      const q = this.notesQuery.toLowerCase();
      list = list.filter(h => `${h.text || ''} ${h.note || ''} ${hlTagsOf(h).join(' ')}`.toLowerCase().includes(q));
    }
    const byCreated = (a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
    if (this.notesScope === 'chapter') {
      list = list.slice().sort((a, b) => (a.chapterIndex || 0) - (b.chapterIndex || 0) || byCreated(a, b));
    } else if (this.notesScope === 'old') {
      list = list.slice().sort(byCreated);
    } else {
      // 最新优先；星标条目置顶
      list = list.slice().sort((a, b) => Number(Boolean(b.starred)) - Number(Boolean(a.starred)) || byCreated(b, a));
    }
    return list;
  }
  _noteItemHtml(h) {
    const color = hlColorOf(h);
    const style = hlStyleOf(h);
    const tags = hlTagsOf(h);
    const selected = this.notesSelected.has(h.id);
    const expanded = this.notesExpanded.has(h.id);
    const excerpt = h.text ? `${h.text.slice(0, 180)}${h.text.length > 180 ? '…' : ''}` : '';
    const chTitle = this.book.chapters[h.chapterIndex]?.title || '未分章';
    const created = formatNoteTime(h.createdAt);
    const edited = h.updatedAt && h.updatedAt !== h.createdAt ? ` · 改于 ${formatNoteTime(h.updatedAt)}` : '';
    return `
      <div class="saved-item ${this.notesBatch ? 'batch' : ''} ${selected ? 'selected' : ''} ${h.starred ? 'starred' : ''}" data-hid="${h.id}">
        ${this.notesBatch ? `<input type="checkbox" class="si-check" data-check="${h.id}" ${selected ? 'checked' : ''} />` : ''}
        <span class="si-color hl-${color}" title="${HL_STYLE_LABELS[style]}"></span>
        ${h.text
          ? `<div class="si-text"><mark class="hl-${color} mk-${style}">${escapeHtml(excerpt)}</mark></div>`
          : '<div class="si-title">自由笔记</div>'}
        ${h.note ? `<div class="si-note-wrap${expanded ? ' expanded' : ''}"><div class="si-note">${escapeHtml(h.note)}</div>${h.note.length > 160 ? `<button type="button" class="si-note-toggle" data-note-toggle="${h.id}" aria-expanded="${expanded}">${expanded ? '收起' : '展开全文'}</button>` : ''}</div>` : ''}
        ${tags.length ? `<div class="si-tags">${tags.map(t => `<button type="button" class="si-tag" data-tag="${escapeAttr(t)}" title="点击按此标签筛选">#${escapeHtml(t)}</button>`).join('')}</div>` : ''}
        <div class="si-footer">
          <span class="si-meta" title="${escapeAttr(chTitle)}">${h.starred ? '<span class="si-pin">★</span>' : ''}${escapeHtml(chTitle)}${created ? ` · ${created}${edited}` : ''}</span>
          <span class="si-actions">
            <button type="button" class="si-star ${h.starred ? 'on' : ''}" data-star="${h.id}" title="${h.starred ? '取消星标' : '标星置顶'}">${h.starred ? '★' : '☆'}</button>
            <button type="button" class="si-copy" data-copy="${h.id}" title="复制摘录与笔记">复制</button>
            <button type="button" class="si-edit" data-edit="${h.id}">编辑</button>
            <button type="button" class="si-del" data-del="${h.id}">删除</button>
          </span>
        </div>
      </div>`;
  }
  renderNotes() {
    const pane = $('pane-notes');
    if (!pane) return;
    const all = (this.book.highlights || []).filter(h => h && (h.note || h.text));
    // 清理失效勾选
    for (const id of [...this.notesSelected]) if (!all.some(h => h.id === id)) this.notesSelected.delete(id);
    const allTags = this._allNoteTags();
    if (this.notesTag !== 'all' && !allTags.some(t => t.tag === this.notesTag)) this.notesTag = 'all';
    const list = this._filteredNotes();
    const colors = [['all', '全部'], ...HL_COLORS.map(c => [c, HL_COLOR_LABELS[c]])];
    const starCount = all.filter(h => h.starred).length;
    const toolbar = `<div class="notes-toolbar">
      <button class="btn btn-primary btn-sm" id="freeNoteBtn">+ 写笔记</button>
      <button class="btn btn-ghost btn-sm" id="notesBatchBtn">${this.notesBatch ? '完成' : '批量'}</button>
      <select id="notesExportSelect" class="notes-select" title="导出当前筛选的笔记"><option value="">导出…</option><option value="md">Markdown</option><option value="doc">Word</option><option value="pdf">PDF（打印）</option></select>
      <button class="btn btn-ghost btn-sm btn-danger" id="clearNotesBtn">清空</button>
    </div>
    <div class="notes-search-row"><input id="notesSearchInput" type="search" placeholder="搜索摘录、笔记或标签…" value="${escapeAttr(this.notesQuery)}" /></div>
    <div class="notes-chip-row">
      ${colors.map(([val, label]) => `<button class="notes-chip ${this.notesColor === val ? 'active' : ''}" data-ncolor="${val}">${val !== 'all' ? `<span class="chip-dot hl-${val}"></span>` : ''}${label}</button>`).join('')}
    </div>
    <div class="notes-filter-row">
      <select id="notesStyleSelect" class="notes-select" title="按标注样式筛选">
        <option value="all" ${this.notesStyle === 'all' ? 'selected' : ''}>全部样式</option>
        ${HL_STYLES.map(st => `<option value="${st}" ${this.notesStyle === st ? 'selected' : ''}>${HL_STYLE_LABELS[st]}</option>`).join('')}
      </select>
      <select id="notesTagSelect" class="notes-select" title="按标签筛选">
        <option value="all" ${this.notesTag === 'all' ? 'selected' : ''}>全部标签${allTags.length ? `（${allTags.length}）` : ''}</option>
        ${allTags.map(t => `<option value="${escapeAttr(t.tag)}" ${this.notesTag === t.tag ? 'selected' : ''}>#${escapeHtml(t.tag)}（${t.count}）</option>`).join('')}
      </select>
      <select id="notesScopeSelect" class="notes-select" title="排序与显示范围">
        <option value="all" ${this.notesScope === 'all' ? 'selected' : ''}>最新优先</option>
        <option value="old" ${this.notesScope === 'old' ? 'selected' : ''}>最早优先</option>
        <option value="chapter" ${this.notesScope === 'chapter' ? 'selected' : ''}>按章节顺序</option>
        <option value="notes" ${this.notesScope === 'notes' ? 'selected' : ''}>仅含有笔记</option>
        <option value="star" ${this.notesScope === 'star' ? 'selected' : ''}>仅星标</option>
      </select>
    </div>
    ${this.notesBatch ? `<div class="notes-batch-row"><label class="check-row"><input type="checkbox" id="notesSelectAll" ${list.length && list.every(h => this.notesSelected.has(h.id)) ? 'checked' : ''}/> 全选</label><span class="notes-batch-hint" id="notesBatchCount">已选 ${this.notesSelected.size} 条</span><button class="btn btn-ghost btn-sm" id="notesBatchStarBtn">标星</button><button class="btn btn-ghost btn-sm" id="notesBatchUnstarBtn">取消星标</button><button class="btn btn-ghost btn-sm btn-danger" id="notesBatchDeleteBtn">删除所选</button></div>` : ''}`;
    const count = `<div class="notes-count">共 ${all.length} 条 · ${all.filter(h => h.note).length} 条含笔记${starCount ? ` · ${starCount} 条星标` : ''}${allTags.length ? ` · ${allTags.length} 个标签` : ''}${list.length !== all.length ? ` · 当前筛选 ${list.length} 条` : ''}</div>`;
    let body = '';
    if (!all.length) {
      body = '<div class="list-empty">选中正文可添加高亮、下划线或写笔记；也可点「+ 写笔记」直接记录想法</div>';
    } else if (!list.length) {
      body = '<div class="list-empty">没有符合当前筛选条件的笔记</div>';
    } else if (this.notesScope === 'chapter') {
      let lastCh = -1;
      for (const h of list) {
        const ch = Number(h.chapterIndex || 0);
        if (ch !== lastCh) {
          body += `<div class="notes-group-title">${escapeHtml(this.book.chapters[ch]?.title || '未分章')}</div>`;
          lastCh = ch;
        }
        body += this._noteItemHtml(h);
      }
    } else {
      body = list.map(h => this._noteItemHtml(h)).join('');
    }
    pane.innerHTML = toolbar + count + body;

    $('freeNoteBtn').onclick = () => this.openNoteModal(null, true);
    $('notesBatchBtn').onclick = () => {
      this.notesBatch = !this.notesBatch;
      if (!this.notesBatch) this.notesSelected.clear();
      this.renderNotes();
    };
    $('notesExportSelect').onchange = (e) => {
      const fmt = e.target.value;
      e.target.value = '';
      if (fmt) this.exportNotes(fmt);
    };
    $('clearNotesBtn').onclick = () => this.clearAllHighlights();
    const searchInput = $('notesSearchInput');
    searchInput.oninput = (e) => {
      this.notesQuery = e.target.value;
      this.renderNotes();
      const inp = $('notesSearchInput');
      inp.focus();
      inp.setSelectionRange(inp.value.length, inp.value.length);
    };
    pane.querySelectorAll('[data-ncolor]').forEach(btn => {
      btn.onclick = () => { this.notesColor = btn.dataset.ncolor; this.renderNotes(); };
    });
    $('notesStyleSelect').onchange = (e) => { this.notesStyle = e.target.value; this.renderNotes(); };
    $('notesTagSelect').onchange = (e) => { this.notesTag = e.target.value; this.renderNotes(); };
    $('notesScopeSelect').onchange = (e) => { this.notesScope = e.target.value; this.renderNotes(); };
    if (this.notesBatch) {
      $('notesSelectAll').onchange = (e) => {
        if (e.target.checked) list.forEach(h => this.notesSelected.add(h.id));
        else this.notesSelected.clear();
        this.renderNotes();
      };
      $('notesBatchStarBtn').onclick = () => this.setSelectedStar(true);
      $('notesBatchUnstarBtn').onclick = () => this.setSelectedStar(false);
      $('notesBatchDeleteBtn').onclick = () => this.deleteSelectedNotes();
    }
    pane.querySelectorAll('.saved-item').forEach(el => {
      el.onclick = (e) => {
        if (e.target.closest('button, input')) return;
        const id = el.dataset.hid;
        if (this.notesBatch) {
          const cb = el.querySelector('.si-check');
          if (cb) cb.checked = !cb.checked;
          this._onNoteCheckChange(id, cb?.checked);
          return;
        }
        const h = list.find(x => x.id === id);
        this.jumpToSaved(h);
      };
    });
    pane.querySelectorAll('.si-check').forEach(cb => {
      cb.onclick = (e) => e.stopPropagation();
      cb.onchange = () => this._onNoteCheckChange(cb.dataset.check, cb.checked);
    });
    pane.querySelectorAll('.si-edit').forEach(btn => {
      btn.onclick = (e) => {
        e.stopPropagation();
        const h = all.find(x => x.id === btn.dataset.edit);
        if (h) this.openNoteModal(h);
      };
    });
    pane.querySelectorAll('.si-del').forEach(btn => {
      btn.onclick = (e) => { e.stopPropagation(); this.removeHighlight(btn.dataset.del); };
    });
    pane.querySelectorAll('.si-star').forEach(btn => {
      btn.onclick = (e) => { e.stopPropagation(); this.toggleHighlightStar(btn.dataset.star); };
    });
    pane.querySelectorAll('.si-copy').forEach(btn => {
      btn.onclick = (e) => { e.stopPropagation(); this.copyHighlight(btn.dataset.copy); };
    });
    pane.querySelectorAll('.si-tag').forEach(btn => {
      btn.onclick = (e) => {
        e.stopPropagation();
        this.notesTag = btn.dataset.tag;
        this.renderNotes();
      };
    });
    pane.querySelectorAll('[data-note-toggle]').forEach(btn => {
      btn.onclick = (e) => {
        e.stopPropagation();
        const id = btn.dataset.noteToggle;
        const open = !this.notesExpanded.has(id);
        if (open) this.notesExpanded.add(id);
        else this.notesExpanded.delete(id);
        const wrap = btn.closest('.si-note-wrap');
        if (wrap) wrap.classList.toggle('expanded', open);
        btn.textContent = open ? '收起' : '展开全文';
        btn.setAttribute('aria-expanded', String(open));
      };
    });
  }
  async setSelectedStar(starred) {
    const ids = [...this.notesSelected];
    if (!ids.length) { this.ctx.toast('请先勾选要处理的笔记', true); return; }
    try {
      const res = await api.post(`/api/books/${this.bookId}/highlights/bulk-patch`, { ids, patch: { starred: Boolean(starred) } });
      const map = new Map((res.items || []).map(it => [it.id, it]));
      this.book.highlights = (this.book.highlights || []).map(h => map.get(h.id) || h);
      this.renderNotes();
      this.ctx.toast(`已${starred ? '标星' : '取消星标'} ${res.items?.length || ids.length} 条`);
    } catch (err) {
      this.ctx.toast(`操作失败：${err.message}`, true);
    }
  }
  _onNoteCheckChange(id, checked) {
    if (checked) this.notesSelected.add(id);
    else this.notesSelected.delete(id);
    const el = document.querySelector(`#pane-notes .saved-item[data-hid="${id}"]`);
    el?.classList.toggle('selected', checked);
    const count = $('notesBatchCount');
    if (count) count.textContent = `已选 ${this.notesSelected.size} 条`;
    const list = this._filteredNotes();
    const allBox = $('notesSelectAll');
    if (allBox) allBox.checked = list.length > 0 && list.every(h => this.notesSelected.has(h.id));
  }
  async deleteSelectedNotes() {
    const ids = [...this.notesSelected];
    if (!ids.length) { this.ctx.toast('请先勾选要删除的笔记', true); return; }
    const items = (this.book.highlights || []).filter(h => ids.includes(h.id));
    try {
      const res = await api.post(`/api/books/${this.bookId}/highlights/bulk-delete`, { ids });
      this.book.highlights = (this.book.highlights || []).filter(h => !ids.includes(h.id));
      this.notesSelected.clear();
      this.notesBatch = false;
      this._pushDeleted('highlight', res.items?.length ? res.items : items);
      this.renderNotes();
      this.refreshHighlights();
      this.ctx.toast(`已删除 ${items.length} 条标注 / 笔记`, false, { label: '撤销', onClick: () => this.undoDelete() });
    } catch (err) {
      this.ctx.toast(`删除失败：${err.message}`, true);
    }
  }

  // ---------- 标注管理：改色 / 删除 / 清空 / 撤销 ----------
  _syncHighlightPopover(h) {
    if (!h) return;
    const preview = $('hpNotePreview');
    if (preview) {
      preview.textContent = h.note || h.text || '';
      preview.hidden = !(h.note || h.text);
    }
    if ($('hpContext')) $('hpContext').textContent = h.note ? '笔记' : '标注';
    document.querySelectorAll('#highlightPopover [data-hp-color]').forEach(d => {
      d.classList.toggle('active', d.dataset.hpColor === hlColorOf(h));
      d.title = `改为${HL_COLOR_LABELS[d.dataset.hpColor] || ''}色`;
    });
    document.querySelectorAll('#highlightPopover [data-hp-style]').forEach(d => {
      d.classList.toggle('active', d.dataset.hpStyle === hlStyleOf(h));
      d.title = `改为${HL_STYLE_LABELS[d.dataset.hpStyle] || ''}`;
    });
    const noteBtn = $('hpNoteBtn');
    noteBtn.textContent = h.note ? '编辑' : '写笔记';
    noteBtn.classList.toggle('on', Boolean(h.note));
    const starBtn = $('hpStarBtn');
    starBtn.textContent = h.starred ? '已星标' : '标星';
    starBtn.classList.toggle('on', Boolean(h.starred));
  }
  openHighlightPopover(hid, target) {
    const h = (this.book.highlights || []).find(x => x.id === hid);
    if (!h) return;
    this.popoverHighlightId = hid;
    const pop = $('highlightPopover');
    $('hpMorePanel').hidden = true;
    $('hpMoreBtn').textContent = '更多';
    $('hpMoreBtn').setAttribute('aria-expanded', 'false');
    this._syncHighlightPopover(h);
    pop.hidden = false;
    $('selectionToolbar').hidden = true;
    // 同一标注可能拆成多个片段（跨行内标签 / 多段摘录），取所有片段的外接矩形定位
    const marks = [...document.querySelectorAll(`#chapterContent mark[data-hid="${cssEsc(hid)}"]`)];
    let rect = target.getBoundingClientRect();
    if (marks.length > 1) {
      let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
      for (const m of marks) {
        const r = m.getBoundingClientRect();
        if (!r.width && !r.height) continue;
        left = Math.min(left, r.left); right = Math.max(right, r.right);
        top = Math.min(top, r.top); bottom = Math.max(bottom, r.bottom);
      }
      if (Number.isFinite(left) && right > left) rect = { left, right, top, bottom, width: right - left, height: bottom - top };
    }
    const pw = pop.offsetWidth, ph = pop.offsetHeight;
    const left = clamp(rect.left + rect.width / 2 - pw / 2, 10, Math.max(10, window.innerWidth - pw - 10));
    let top = rect.bottom + 8;
    if (top + ph > window.innerHeight - 10) top = Math.max(64, rect.top - ph - 8);
    pop.style.left = `${left}px`;
    pop.style.top = `${Math.round(top)}px`;
  }
  closeHighlightPopover() {
    $('highlightPopover').hidden = true;
    this.popoverHighlightId = null;
  }

  // ---------- 脚注 / 内链 ----------
  handleContentLink(a, e) {
    const href = a.getAttribute('href') || '';
    if (!href) return false;
    if (/^https?:/i.test(href) || /^mailto:/i.test(href)) return false;
    e.preventDefault();
    e.stopPropagation();
    const rect = a.getBoundingClientRect();
    if (href.startsWith('#')) {
      this.openFootnoteForAnchor(decodeSafe(href.slice(1)), { sameChapter: true, rect });
      return true;
    }
    const m = href.match(/^(?:epub|mobi|fb2|kf8):(.+)$/i);
    let rest = (m ? m[1] : href).replace(/^\/+/, '');
    let [pathPart, hashPart] = rest.split('#');
    let anchor = hashPart ? decodeSafe(hashPart) : '';
    pathPart = decodeSafe(pathPart || '');
    if ((!pathPart || /\/$/.test(pathPart)) && anchor) {
      this.openFootnoteForAnchor(anchor, { sameChapter: true, rect });
      return true;
    }
    const idx = this.findChapterByHref(pathPart);
    if (idx < 0) {
      this.ctx.toast?.('未找到链接指向的章节', true);
      return true;
    }
    if (idx === this.chapterIndex) {
      if (anchor) this.openFootnoteForAnchor(anchor, { sameChapter: true, rect });
      else this.ctx.toast?.('链接指向当前章节');
      return true;
    }
    this.openFootnoteFromChapter(idx, anchor, rect);
    return true;
  }
  findChapterByHref(pathPart) {
    if (!pathPart) return -1;
    const norm = (s) => String(s || '').replace(/^(epub|mobi|fb2|kf8):/i, '').replace(/^\/+/, '').replace(/\\/g, '/').toLowerCase();
    const target = norm(pathPart);
    const targetBase = target.split('/').pop();
    return (this.book.chapters || []).findIndex(ch => {
      const h = norm(ch.href);
      if (!h) return false;
      const base = h.split('/').pop();
      return h === target || h.endsWith('/' + target) || base === targetBase;
    });
  }
  _findAnchor(root, anchor) {
    if (!root || !anchor) return null;
    const esc = String(anchor).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    return root.querySelector(`[id="${esc}"]`) || root.querySelector(`[name="${esc}"]`) || (root.getElementById ? root.getElementById(anchor) : null);
  }
  _extractNoteText(el) {
    if (!el) return '';
    let node = el;
    let text = (node.textContent || '').replace(/\s+/g, ' ').trim();
    if (!text) {
      const next = node.nextElementSibling;
      if (next?.textContent?.trim()) node = next;
      else if (node.parentElement?.textContent?.trim()) node = node.parentElement;
      text = (node.textContent || '').replace(/\s+/g, ' ').trim();
    }
    return text.slice(0, 1600);
  }
  async openFootnoteForAnchor(anchor, opts = {}) {
    if (!anchor) return;
    const content = $('chapterContent');
    let el = this._findAnchor(content, anchor);
    if (!el) {
      // 可能被高亮包裹或位于桥接章节中，退化为按文本提示
      this.ctx.toast?.('未找到注释位置', true);
      return;
    }
    // 高亮 mark 可能包裹了锚点元素内部，仍能拿到文本
    const text = this._extractNoteText(el);
    if (!text) {
      this.pushHistory();
      this.closeFootnote();
      this.locateAnchorInChapter(anchor);
      return;
    }
    this.showFootnotePopover(text, { kind: 'anchor', anchor }, opts.rect);
  }
  async openFootnoteFromChapter(idx, anchor, rect) {
    try {
      const data = await this.fetchChapter(idx);
      const doc = new DOMParser().parseFromString(data.html || '', 'text/html');
      const el = anchor ? this._findAnchor(doc, anchor) : null;
      const text = (el ? this._extractNoteText(el) : (doc.body?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 1200));
      if (!text) { this.ctx.toast?.('未找到注释内容', true); return; }
      this.showFootnotePopover(text, { kind: 'chapter', chapterIndex: idx, anchor }, rect);
    } catch (err) {
      this.ctx.toast?.(`读取注释失败：${err.message}`, true);
    }
  }
  showFootnotePopover(text, jump, rect) {
    this._footnoteJump = jump;
    $('footnotePopover').hidden = true;
    $('footnoteBody').textContent = text;
    $('footnoteJumpBtn').hidden = !jump;
    $('footnoteJumpBtn').textContent = jump?.kind === 'chapter' ? '跳转到出处' : '跳到注释位置';
    const pop = $('footnotePopover');
    pop.hidden = false;
    const w = pop.offsetWidth;
    const h = pop.offsetHeight;
    const r = rect || { left: window.innerWidth / 2 - 1, top: window.innerHeight * 0.45, width: 2, height: 0, bottom: window.innerHeight * 0.45 };
    const left = clamp(r.left + (r.width || 0) / 2 - w / 2, 12, Math.max(12, window.innerWidth - w - 12));
    let top = (r.bottom ?? r.top) + 10;
    if (top + h > window.innerHeight - 12) top = Math.max(12, r.top - h - 10);
    pop.style.left = `${left}px`;
    pop.style.top = `${Math.max(12, top)}px`;
  }
  closeFootnote() {
    const pop = $('footnotePopover');
    if (pop) pop.hidden = true;
    this._footnoteJump = null;
  }
  jumpToFootnote() {
    const jump = this._footnoteJump;
    if (!jump) return;
    this.closeFootnote();
    this.pushHistory();
    if (jump.kind === 'anchor') {
      this.locateAnchorInChapter(jump.anchor);
    } else if (jump.kind === 'chapter') {
      this.loadChapter(jump.chapterIndex, { anchor: jump.anchor, scrollRatio: 0 });
    }
  }
  locateAnchorInChapter(anchor) {
    const content = $('chapterContent');
    if (!content || !anchor) return;
    const el = this._findAnchor(content, anchor);
    if (!el) { this.ctx.toast?.('未找到注释位置', true); return; }
    if (this.settings.viewMode === 'paginated') {
      const vp = $('chapterViewport');
      const { gap, pageWidth, spread } = this.getPageMetrics();
      const left = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--page-left')) || 24;
      content.style.transform = 'none';
      const fresh = el.getBoundingClientRect();
      const vpRect = vp.getBoundingClientRect();
      const step = (pageWidth + gap) * (spread ? 2 : 1);
      this.paginatedPage = clamp(Math.floor((fresh.left - vpRect.left - left) / step), 0, Math.max(0, this.paginatedTotal - 1));
      this.updatePagination();
    } else {
      const vp = $('chapterViewport');
      const r = el.getBoundingClientRect();
      const vr = vp.getBoundingClientRect();
      vp.scrollTop = Math.max(0, vp.scrollTop + (r.top - vr.top) - 28);
    }
    el.classList.add('anchor-flash');
    setTimeout(() => el.classList.remove('anchor-flash'), 1700);
  }

  // ---------- 查词 / 生词本 ----------
  async lookupSelection() {
    const raw = (this.selectionText || '').trim();
    if (!raw) { this.ctx.toast?.('请先选中要查询的文字', true); return; }
    const bar = $('selectionToolbar');
    const rect = bar.getBoundingClientRect();
    bar.hidden = true;
    this.lookupWord(raw, rect, true);
  }

  async lookupWord(raw, anchorRect, fromSelection = false) {
    raw = String(raw || '').trim();
    if (!raw) return;
    this._dictSourceText = fromSelection ? raw : '';
    const pop = $('dictPopover');
    const seq = ++this._dictSeq;
    this._dictQuery = raw;
    this._dictResult = null;
    this._dictTab = null;
    this._dictAnchor = anchorRect || (pop.hidden ? null : pop.getBoundingClientRect());
    this.stopDictAudio();
    this._showDictShell(raw);

    try {
      const data = await api.get(`/api/dict?q=${encodeURIComponent(raw.slice(0, 80))}`);
      if (seq !== this._dictSeq) return;
      this._dictResult = data;
      this.renderDictResult(data, raw);
    } catch (err) {
      if (seq !== this._dictSeq) return;
      this._dictResult = { query: raw, lang: 'zh', error: err.message || '查询失败', empty: true };
      this.renderDictResult(this._dictResult, raw);
    }
  }

  _showDictShell(raw) {
    const pop = $('dictPopover');
    const preview = raw.length > 16 ? `${raw.slice(0, 16)}…` : raw;
    $('dictWord').textContent = preview;
    $('dictPhon').innerHTML = '';
    $('dictSub').textContent = '正在查询…';
    $('dictTabs').hidden = true;
    $('dictTabs').innerHTML = '';
    $('dictBody').innerHTML = '<div class="dict-loading"><span class="dict-spinner"></span>正在查阅汉典与词典…</div>';
    $('dictNote').textContent = '';
    $('dictSaveBtn').disabled = true;
    $('dictCopyBtn').disabled = true;
    pop.hidden = false;
    pop.scrollTop = 0;
    $('dictBody').scrollTop = 0;
    this.placeDictPopover(this._dictAnchor);
  }

  placeDictPopover(anchorRect) {
    const pop = $('dictPopover');
    if (!pop || pop.hidden || !anchorRect) return;
    const vw = window.innerWidth, vh = window.innerHeight;
    const w = Math.min(440, vw - 20);
    let left = anchorRect.left + anchorRect.width / 2 - w / 2;
    left = clamp(left, 10, Math.max(10, vw - w - 10));
    pop.style.left = `${left}px`;
    pop.style.top = '10px';
    const h = pop.offsetHeight;
    let top = anchorRect.bottom + 10;
    if (top + h > vh - 10) top = anchorRect.top - h - 10;
    top = clamp(top, 10, Math.max(10, vh - h - 10));
    pop.style.top = `${top}px`;
  }

  dictSpeakChip(html, audio, say, lang, cls = '', audioList = null) {
    const listAttr = audioList && audioList.length > 1 ? ` data-dict-audio-list="${escapeHtml(audioList.join('|'))}"` : '';
    return `<button type="button" class="dict-phon-chip ${cls}"${audio ? ` data-dict-audio="${escapeHtml(audio)}"` : ''}${listAttr} data-say="${escapeHtml(say || '')}" data-lang="${escapeHtml(lang || 'zh-CN')}">${html}</button>`;
  }

  dictChip(word) {
    return `<button type="button" class="dict-chip" data-dict-word="${escapeHtml(word)}">${escapeHtml(word)}</button>`;
  }

  renderDictResult(data, raw, keepTab = false) {
    const d = data || {};
    const prevTab = keepTab ? this._dictTab : null;
    this.renderDictHeader(d);
    const tabs = this.dictTabsFor(d);
    let active = tabs.some((t) => t.id === prevTab) ? prevTab : (tabs[0]?.id || '');
    if (!tabs.length && (d.error || d.empty)) active = '';
    this._dictTab = active;
    const tabsEl = $('dictTabs');
    if (tabs.length > 1) {
      tabsEl.hidden = false;
      tabsEl.innerHTML = tabs.map((t) => `<button type="button" class="dict-tab${t.id === active ? ' is-active' : ''}" data-tab="${t.id}" role="tab">${escapeHtml(t.label)}</button>`).join('');
    } else {
      tabsEl.hidden = true;
      tabsEl.innerHTML = '';
    }
    const body = $('dictBody');
    body.innerHTML = this.dictTabHtml(d, active, raw);
    body.scrollTop = 0;
    const hasContent = this.dictHasContent(d);
    $('dictSaveBtn').disabled = !hasContent;
    $('dictCopyBtn').disabled = !hasContent;
    $('dictNote').textContent = d.error ? '' : (d.sources || []).join(' · ');
    if (this._dictAnchor) requestAnimationFrame(() => this.placeDictPopover(this._dictAnchor));
  }

  dictTabsFor(d) {
    if (d.error) return [];
    if (d.fallback?.length) return [];
    if (d.empty) return [];
    const tabs = [];
    if (d.lang === 'en') {
      if (d.ec?.length || d.ee?.length) tabs.push({ id: 'ec', label: '释义' });
      if (d.etym?.length || d.syno?.length || d.rel?.length) tabs.push({ id: 'etym', label: '词源 · 同义' });
      if (d.examples?.length) tabs.push({ id: 'eg', label: '例句' });
      return tabs;
    }
    const m = d.modern || {}, a = d.ancient || {};
    const hasModern = m.norm?.length || m.basic?.length || m.guoyu?.length;
    const rel = d.related || {};
    const hasRelated = rel.words?.length || rel.chengyu?.length || rel.syn?.length;
    if (hasModern || hasRelated) tabs.push({ id: 'modern', label: '现代释义' });
    const hasAncient = a.detail?.length || a.shuowen?.length || a.kangxi?.paras?.length || a.yinyun?.length;
    if (hasAncient) tabs.push({ id: 'ancient', label: (a.detailHasCites || d.isChar) ? '古义书证' : '词典释义' });
    if (d.gloss?.hanEng?.length || d.gloss?.trans?.length) tabs.push({ id: 'gloss', label: '英译' });
    if (d.baike) tabs.push({ id: 'baike', label: '百科' });
    return tabs;
  }

  dictHasContent(d) {
    if (!d || d.error) return false;
    if (d.fallback?.length) return true;
    if (d.empty) return false;
    if (d.lang === 'en') return !!(d.ec?.length || d.ee?.length || d.etym?.length || d.syno?.length || d.examples?.length);
    return !!(d.modern?.norm?.length || d.modern?.basic?.length || d.modern?.guoyu?.length || d.ancient?.detail?.length ||
      d.ancient?.shuowen?.length || d.ancient?.kangxi?.paras?.length || d.ancient?.yinyun?.length || d.baike);
  }

  renderDictHeader(d) {
    const zh = d.lang !== 'en';
    const word = zh ? (d.query || '') : (d.headword || d.query || '');
    $('dictWord').textContent = word;
    const phon = [];
    if (zh) {
      phon.push(this.dictSpeakChip(`${DICT_SPK}<span>朗读</span>`, d.audio?.word || '', d.query || word, 'zh-CN', 'dict-phon-speak'));
      const rs = d.readings || [];
      for (const r of rs) {
        if (r.pinyin) {
          const urls = (r.audioUrls && r.audioUrls.length) ? r.audioUrls : (r.audioUrl ? [r.audioUrl] : []);
          if (urls.length) phon.push(this.dictSpeakChip(`${escapeHtml(r.pinyin)} ${DICT_SPK}`, urls[0], r.pinyin, 'zh-CN', 'dict-phon-py', urls.length > 1 ? urls : null));
          else phon.push(`<span class="dict-phon-chip dict-phon-py">${escapeHtml(r.pinyin)}</span>`);
        }
        if (r.zhuyin) phon.push(`<span class="dict-phon-chip dict-phon-zy">${escapeHtml(r.zhuyin)}</span>`);
      }
    } else {
      const say = word || d.query;
      if (d.phonetic?.uk) {
        phon.push(this.dictSpeakChip(`<span class="dp-tag">英</span>/${escapeHtml(d.phonetic.uk)}/ ${DICT_SPK}`, d.audio?.uk || '', say, 'en-GB', 'dict-phon-py'));
      }
      if (d.phonetic?.us) {
        phon.push(this.dictSpeakChip(`<span class="dp-tag">美</span>/${escapeHtml(d.phonetic.us)}/ ${DICT_SPK}`, d.audio?.us || '', say, 'en-US', 'dict-phon-py'));
      }
      if (!d.phonetic?.uk && !d.phonetic?.us) {
        phon.push(this.dictSpeakChip(`${DICT_SPK}<span>朗读</span>`, d.audio?.uk || '', say, 'en-US', 'dict-phon-speak'));
      }
    }
    $('dictPhon').innerHTML = phon.join('');

    const sub = [];
    if (d.note) sub.push(`<span class="dict-note-inline">${escapeHtml(d.note)}</span>`);
    if (zh) {
      const m = d.meta || {};
      if (m.部首) sub.push(`部首 ${escapeHtml(m.部首)}`);
      if (m.总笔画) sub.push(`${escapeHtml(m.总笔画)} 画`);
      if (m.字形结构) sub.push(escapeHtml(m.字形结构));
    }
    $('dictSub').innerHTML = sub.join('<span class="dict-phon-sep">·</span>');
    $('dictSub').title = (zh && (d.meta || {})['字形分析']) ? `字形分析：${d.meta['字形分析']}` : '';
  }

  dictTabHtml(d, tab, raw) {
    if (d.error) {
      return `<div class="dict-empty">查询失败：${escapeHtml(d.error)}<br>请检查网络连接后重试，或换一个词试试。</div>`;
    }
    if (d.fallback?.length) {
      return `<div class="dict-sec"><div class="dict-sec-title">网络释义<span class="dict-src">有道词典</span></div>${d.fallback.map((e) => `<div class="dict-sense"><span class="dict-pos">${escapeHtml(e.word || d.query)}</span><span class="dict-def">${escapeHtml(e.meaning)}</span></div>`).join('')}</div><div class="dict-empty">词典库没有收录「${escapeHtml(d.query)}」的详细释义，以上为简明释义。</div>`;
    }
    if (d.empty) {
      return `<div class="dict-empty">没有找到「${escapeHtml(d.query || raw)}」的释义。<br>可以试试只选中单个字或词，或换用简体写法。</div>`;
    }
    if (d.lang === 'en') {
      if (tab === 'ec') return this.dictEnEcHtml(d);
      if (tab === 'etym') return this.dictEnEtymHtml(d);
      if (tab === 'eg') return this.dictEnEgHtml(d);
      return this.dictEnEcHtml(d);
    }
    if (tab === 'ancient') return this.dictAncientHtml(d);
    if (tab === 'gloss') return this.dictGlossHtml(d);
    if (tab === 'baike') return `<div class="dict-baike">${escapeHtml(d.baike || '')}</div>`;
    return this.dictModernHtml(d);
  }

  dictNormHtml(r) {
    const tags = [];
    if (r.style) tags.push(`<span class="dict-tag dict-tag-reg">${escapeHtml(DICT_STYLE_LABELS[r.style] || r.style)}</span>`);
    const senses = r.senses.map((s) => this.dictNormSenseHtml(s)).join('');
    return `<div class="dict-reading"><div class="dict-reading-head"><span class="dict-py">${escapeHtml(r.pinyin || '')}</span>${tags.join('')}</div>${r.note ? `<div class="dict-note-inline">${escapeHtml(r.note)}</div>` : ''}${senses}${r.seealso ? `<div class="dict-note-inline">${escapeHtml(r.seealso)}</div>` : ''}</div>`;
  }

  dictNormSenseHtml(s) {
    const pos = s.pos ? `<span class="dict-pos">${escapeHtml(s.pos)}</span>` : '';
    const eg = s.examples?.length ? `<div class="dict-eg">${escapeHtml(s.examples.join('；'))}</div>` : '';
    const subs = s.subs?.length ? `<ul class="dict-subs">${s.subs.map((ss) => {
      const spos = ss.pos ? `<span class="dict-pos">${escapeHtml(ss.pos)}</span>` : '';
      const seg = ss.examples?.length ? `<div class="dict-eg">${escapeHtml(ss.examples.join('；'))}</div>` : '';
      return `<li>${spos}<span class="dict-sub-def">${escapeHtml(ss.def)}</span>${seg}</li>`;
    }).join('')}</ul>` : '';
    return `<div class="dict-sense">${pos}<span class="dict-def">${escapeHtml(s.def)}</span>${eg}${subs}</div>`;
  }

  dictModernHtml(d) {
    const m = d.modern || {};
    const out = [];
    if (m.norm?.length) {
      out.push(`<div class="dict-sec-title">现代释义<span class="dict-src">${escapeHtml(m.normSource || '现代汉语规范词典')}</span></div>`);
      for (const r of m.norm) out.push(this.dictNormHtml(r));
    }
    if (m.basic?.length) {
      const folded = m.norm?.length > 0;
      const body = m.basic.map((r) => {
        const items = r.items.map((it) => `<div class="dict-sense"><span class="dict-def">${escapeHtml(it.def)}</span>${it.eg ? `<div class="dict-eg">${escapeHtml(it.eg.replace(/～/g, d.query || ''))}</div>` : ''}</div>`).join('');
        return `<div class="dict-reading"><div class="dict-reading-head"><span class="dict-py">${escapeHtml(r.pinyin || '')}</span>${r.zhuyin ? `<span class="dict-tag">${escapeHtml(r.zhuyin)}</span>` : ''}</div>${items}</div>`;
      }).join('');
      out.push(`<details class="dict-fold"${folded ? '' : ' open'}><summary>汉典 · 基本解释</summary>${body}</details>`);
    }
    if (m.guoyu?.length) {
      const body = m.guoyu.map((r) => {
        const items = r.items.map((it) => {
          const pos = it.pos ? `<span class="dict-pos">${escapeHtml(it.pos)}</span>` : '';
          const cites = it.cites?.length ? `<div class="dict-cites">${it.cites.map((c) => `<div class="dict-cite">${escapeHtml(c)}</div>`).join('')}</div>` : '';
          return `<div class="dict-sense">${pos}<span class="dict-def">${escapeHtml(it.def)}</span>${cites}</div>`;
        }).join('');
        return `<div class="dict-reading"><div class="dict-reading-head"><span class="dict-py">${escapeHtml(r.pinyin || '')}</span>${r.zhuyin ? `<span class="dict-tag">${escapeHtml(r.zhuyin)}</span>` : ''}</div>${items}</div>`;
      }).join('');
      out.push(`<details class="dict-fold"><summary>国语辞典（台湾）</summary>${body}</details>`);
    }
    out.push(this.dictRelatedHtml(d.related));
    return out.join('') || '<div class="dict-empty">暂无现代释义。</div>';
  }

  dictRelatedHtml(rel) {
    if (!rel) return '';
    const blocks = [];
    if (rel.syn?.length) {
      for (const g of rel.syn) {
        blocks.push(`<div class="dict-sec"><div class="dict-sec-title">${escapeHtml(g.label || '近义词')}</div><div class="dict-chips">${g.words.map((w) => this.dictChip(w)).join('')}</div></div>`);
      }
    }
    if (rel.words?.length) {
      blocks.push(`<div class="dict-sec"><div class="dict-sec-title">组词<span class="dict-src">点击可继续查词</span></div><div class="dict-chips">${rel.words.map((w) => this.dictChip(w)).join('')}</div></div>`);
    }
    if (rel.chengyu?.length) {
      blocks.push(`<div class="dict-sec"><div class="dict-sec-title">成语</div><div class="dict-chips">${rel.chengyu.map((w) => this.dictChip(w)).join('')}</div></div>`);
    }
    return blocks.join('');
  }

  dictAncientHtml(d) {
    const a = d.ancient || {};
    const out = [];
    if (a.detail?.length) {
      const html = a.detail.map((r) => this.dictXxjsReadingHtml(r)).join('');
      const classical = a.detailHasCites || d.isChar;
      out.push(`<div class="dict-sec"><div class="dict-sec-title">${classical ? '古义与书证' : '词典释义'}<span class="dict-src">汉典 · ${classical ? '详细解释' : '词语解释'}</span></div>${html}</div>`);
    }
    if (a.shuowen?.length) {
      out.push(`<div class="dict-sec"><div class="dict-sec-title">说文解字<span class="dict-src">东汉 · 许慎</span></div>${a.shuowen.map((b) => `<div class="dict-ancient-label">${escapeHtml(b.title || '')}</div><div class="dict-ancient-text">${escapeHtml(b.text || '')}</div>`).join('')}</div>`);
    }
    if (a.kangxi?.paras?.length) {
      const head = a.kangxi.paras.slice(0, 4).map((p) => `<div>${escapeHtml(p)}</div>`).join('');
      const rest = a.kangxi.paras.slice(4);
      const more = rest.length ? `<details class="dict-fold"><summary>展开其余 ${rest.length} 段</summary>${rest.map((p) => `<div>${escapeHtml(p)}</div>`).join('')}</details>` : '';
      out.push(`<div class="dict-sec"><div class="dict-sec-title">康熙字典<span class="dict-src">${escapeHtml(a.kangxi.ref || '')}</span></div><div class="dict-ancient-text">${head}${more}</div></div>`);
    }
    if (a.yinyun?.length) {
      const mainLabels = ['国际音标', '唐代读音', '中古音', '近代音', '上古音'];
      const main = a.yinyun.filter((r) => mainLabels.includes(r.label));
      const rest = a.yinyun.filter((r) => !mainLabels.includes(r.label));
      const kv = (r) => `<div class="dict-kv"><span class="k">${escapeHtml(r.label)}</span><span>${escapeHtml(r.value)}</span></div>`;
      const rows = main.map(kv).join('');
      const folded = rest.length ? `<details class="dict-fold"><summary>方言与周边语言读音</summary>${rest.map(kv).join('')}</details>` : '';
      out.push(`<div class="dict-sec"><div class="dict-sec-title">古音与音韵<span class="dict-src">汉典 · 音韵方言</span></div>${rows}${folded}</div>`);
    }
    return out.join('') || '<div class="dict-empty">暂无古义资料。</div>';
  }

  dictXxjsReadingHtml(r) {
    const groups = (r.groups || []).map((g) => {
      const prefix = g.pos ? `<div class="dict-group-head"><span class="dict-pos">${escapeHtml(g.pos)}</span></div>` : '';
      const items = [];
      for (const it of g.items || []) {
        const pos = it.pos ? `<span class="dict-pos">${escapeHtml(it.pos)}</span>` : '';
        const en = it.en ? `<span class="dict-tag dict-tag-en">${escapeHtml(it.en)}</span>` : '';
        const cites = it.cites?.length ? `<div class="dict-cites">${it.cites.map((c) => `<div class="dict-cite">${c.text ? `<span class="cite-text">“${escapeHtml(c.text)}”</span>` : ''}${c.source ? `<span class="cite-src">—— ${escapeHtml(c.source)}</span>` : ''}${c.note ? `<div class="dict-cite-note">${escapeHtml(c.note)}</div>` : ''}</div>`).join('')}</div>` : '';
        const egs = it.egs?.length ? `<div class="dict-eg">${escapeHtml(it.egs.join('；'))}</div>` : '';
        items.push(`<div class="dict-sense">${pos}<span class="dict-def">${escapeHtml(it.def || '')}</span>${en}${cites}${egs}</div>`);
      }
      let itemsHtml = items.join('');
      if (items.length > 8) {
        itemsHtml = items.slice(0, 8).join('') + `<details class="dict-fold"><summary>展开其余 ${items.length - 8} 条义项</summary>${items.slice(8).join('')}</details>`;
      }
      return `${prefix}${itemsHtml}`;
    }).join('');
    const head = r.pinyin ? `<div class="dict-reading-head"><span class="dict-py">${escapeHtml(r.pinyin)}</span>${r.zhuyin ? `<span class="dict-tag">${escapeHtml(r.zhuyin)}</span>` : ''}</div>` : '';
    return `<div class="dict-reading">${head}${groups}</div>`;
  }

  dictGlossHtml(d) {
    const g = d.gloss || {};
    const out = [];
    if (g.trans?.length) {
      out.push(`<div class="dict-sec"><div class="dict-sec-title">多语翻译<span class="dict-src">汉典</span></div>${g.trans.map((t) => `<div class="dict-kv"><span class="k">${escapeHtml(t.lang)}</span><span>${escapeHtml(t.text)}</span></div>`).join('')}</div>`);
    }
    if (g.hanEng?.length) {
      const html = g.hanEng.map((entry) => {
        const items = entry.items.map((it) => {
          const en = it.en ? `<div class="dict-gloss-en">${escapeHtml(it.en)}</div>` : '';
          const cn = it.cn ? `<div class="dict-gloss-cn">${escapeHtml(it.cn)}</div>` : '';
          const sents = it.sents?.length ? `<div class="dict-eg">${it.sents.map((s) => escapeHtml(`${s.en}${s.cn ? ` / ${s.cn}` : ''}`)).join('；')}</div>` : '';
          return `<div class="dict-sense">${en}${cn}${sents}</div>`;
        }).join('');
        return `<div class="dict-reading">${entry.phone ? `<div class="dict-reading-head"><span class="dict-py">${escapeHtml(entry.phone)}</span></div>` : ''}${items}</div>`;
      }).join('');
      out.push(`<div class="dict-sec"><div class="dict-sec-title">汉英释义<span class="dict-src">吴光华汉英大词典</span></div>${html}</div>`);
    }
    return out.join('') || '<div class="dict-empty">暂无英文释义。</div>';
  }

  dictEnEcHtml(d) {
    const out = [];
    if (d.ec?.length) {
      out.push(`<div class="dict-sec"><div class="dict-sec-title">英汉释义<span class="dict-src">有道词典</span></div>${d.ec.map((x) => `<div class="dict-sense">${x.pos ? `<span class="dict-pos">${escapeHtml(x.pos)}</span>` : ''}<span class="dict-def">${escapeHtml(x.def)}</span></div>`).join('')}</div>`);
    }
    if (d.ee?.length) {
      const html = d.ee.map((x) => {
        const sim = x.similar?.length ? `<div class="dict-chips dict-chips-sm">${x.similar.map((w) => this.dictChip(w)).join('')}</div>` : '';
        return `<div class="dict-en-def">${x.pos ? `<span class="dict-pos">${escapeHtml(x.pos)}</span>` : ''}<span class="dict-def">${escapeHtml(x.def)}</span>${x.examples?.length ? `<div class="dict-eg">${escapeHtml(x.examples.join('；'))}</div>` : ''}${sim ? `<div class="dict-similar">近义 ${sim}</div>` : ''}</div>`;
      }).join('');
      out.push(`<div class="dict-sec"><div class="dict-sec-title">英英释义<span class="dict-src">WordNet</span></div>${html}</div>`);
    }
    return out.join('') || '<div class="dict-empty">暂无释义。</div>';
  }

  dictEnEtymHtml(d) {
    const out = [];
    if (d.etym?.length) {
      out.push(`<div class="dict-sec"><div class="dict-sec-title">词源</div>${d.etym.map((t) => `<div class="dict-baike">${escapeHtml(t)}</div>`).join('')}</div>`);
    }
    if (d.syno?.length) {
      const html = d.syno.map((s) => {
        const chips = (arr) => (arr?.length ? `<div class="dict-chips">${arr.map((w) => this.dictChip(w)).join('')}</div>` : '');
        const pos = s.pos ? `<span class="dict-pos">${escapeHtml(s.pos)}</span>` : '';
        const tran = s.tran ? `<span class="dict-syno-tran">${escapeHtml(s.tran)}</span>` : '';
        const head = pos || tran ? `<div class="dict-syno-head">${pos}${tran}</div>` : '';
        const syns = s.syns?.length ? `<div class="dict-similar">近义 ${chips(s.syns)}</div>` : '';
        const ants = s.ants?.length ? `<div class="dict-similar">反义 ${chips(s.ants)}</div>` : '';
        return `<div class="dict-syno">${head}${chips(s.words)}${syns}${ants}</div>`;
      }).join('');
      out.push(`<div class="dict-sec"><div class="dict-sec-title">同义词</div>${html}</div>`);
    }
    if (d.rel?.length) {
      const html = d.rel.map((r) => `<div class="dict-note-inline">${escapeHtml(r.pos || '')}</div><div class="dict-chips">${r.words.map((w) => `<button type="button" class="dict-chip" data-dict-word="${escapeHtml(w.w)}" title="${escapeHtml(w.tran || '')}">${escapeHtml(w.w)}</button>`).join('')}</div>`).join('');
      out.push(`<div class="dict-sec"><div class="dict-sec-title">派生词</div>${html}</div>`);
    }
    return out.join('') || '<div class="dict-empty">暂无词源信息。</div>';
  }

  dictEnEgHtml(d) {
    return (d.examples || []).map((p) => `<div class="dict-en-ex"><div class="en">${escapeHtml(p.en || '')}</div>${p.zh ? `<div class="zh">${escapeHtml(p.zh)}</div>` : ''}</div>`).join('') || '<div class="dict-empty">暂无例句。</div>';
  }

  dictPlainText(d) {
    const lines = [];
    if (d.lang === 'en') {
      const word = d.headword || d.query;
      const ph = [];
      if (d.phonetic?.uk) ph.push(`英 /${d.phonetic.uk}/`);
      if (d.phonetic?.us && d.phonetic.us !== d.phonetic.uk) ph.push(`美 /${d.phonetic.us}/`);
      lines.push(`【${word}】${ph.join(' ')}`);
      for (const x of (d.ec || []).slice(0, 6)) lines.push(`${x.pos ? `${x.pos} ` : ''}${x.def}`);
      for (const x of (d.ee || []).slice(0, 4)) lines.push(`· ${x.pos ? `${x.pos} ` : ''}${x.def}`);
      if (d.etym?.length) lines.push(`词源：${d.etym[0]}`);
      if (d.syno?.length) {
        const ws = d.syno.flatMap((s) => s.words || []).slice(0, 8);
        if (ws.length) lines.push(`同义词：${ws.join(' / ')}`);
      }
      if (d.examples?.length) lines.push(`例句：${d.examples[0].en}`);
      return lines.join('\n').slice(0, 1600);
    }
    const rs = (d.readings || []).filter((r) => r.pinyin);
    lines.push(`【${d.query}】${rs.length ? ` ${rs.map((r) => r.pinyin).join(' / ')}` : ''}`);
    const m = d.modern || {};
    if (m.norm?.length) {
      lines.push('〔现代〕');
      for (const r of m.norm) {
        const label = r.style ? `〔${DICT_STYLE_LABELS[r.style] || r.style}〕` : '';
        for (const s of r.senses.slice(0, 4)) {
          const prefix = `${label}${s.pos ? `[${s.pos}]` : ''}`;
          lines.push(prefix ? `${prefix} ${s.def}` : s.def);
        }
      }
    } else if (m.basic?.length) {
      lines.push('〔基本解释〕');
      for (const r of m.basic) for (const it of r.items.slice(0, 6)) lines.push(`${it.def}${it.eg ? ` 例：${it.eg.replace(/～/g, d.query || '')}` : ''}`);
    }
    const a = d.ancient || {};
    if (a.detail?.length) {
      lines.push('〔古义〕');
      let n = 0;
      outer: for (const r of a.detail) {
        for (const g of r.groups) {
          for (const it of g.items) {
            if (n++ >= 6) break outer;
            const cite = it.cites?.[0]?.source ? ` —— ${it.cites[0].source}` : '';
            const prefix = g.pos || it.pos ? `[${g.pos || it.pos}]` : '';
            lines.push(`${prefix ? `${prefix} ` : ''}${it.def}${cite}`);
          }
        }
      }
    }
    if (a.shuowen?.[0]?.text) lines.push(`〔说文解字〕${a.shuowen[0].text.slice(0, 140)}`);
    if (a.kangxi?.paras?.[0]) lines.push(`〔康熙字典〕${a.kangxi.paras[0].slice(0, 140)}`);
    if (d.fallback?.length) for (const e of d.fallback) lines.push(`${e.word}：${e.meaning}`);
    return lines.join('\n').slice(0, 1600);
  }

  async copyDictResult() {
    const d = this._dictResult;
    if (!d || !this.dictHasContent(d)) return;
    try {
      await navigator.clipboard.writeText(this.dictPlainText(d));
      this.ctx.toast?.('已复制释义');
    } catch {
      this.ctx.toast?.('复制失败', true);
    }
  }

  async saveDictToNotes() {
    const d = this._dictResult;
    if (!d || !this.dictHasContent(d)) return;
    const text = (this._dictSourceText || d.original || d.query || '').trim().slice(0, 400);
    const note = `【查词】${this.dictPlainText(d)}`;
    try {
      const item = await api.post(`/api/books/${this.bookId}/highlights`, {
        chapterIndex: this.chapterIndex,
        spineIndex: this.spineIndex,
        text,
        color: 'blue',
        style: 'highlight',
        tags: ['生词'],
        note: note.slice(0, 2000)
      });
      this.book.highlights = this.book.highlights || [];
      this.book.highlights.push(item);
      this.closeDictPopover();
      this.refreshHighlights();
      if (!$('sideDrawer').hidden && $('sideDrawer').dataset.activeTab === 'notes') this.renderNotes();
      this.ctx.toast?.('已存入生词本（可在笔记面板查看）');
      window.getSelection()?.removeAllRanges();
      this.selectionText = '';
    } catch (err) {
      this.ctx.toast?.(`保存失败：${err.message}`, true);
    }
  }

  playDictAudio(url, say, lang, list = null) {
    this.stopDictAudio();
    const fallback = () => this.speakDictText(say, lang);
    const urls = list && list.length ? list : (url ? [url] : []);
    if (!urls.length) { fallback(); return; }
    let idx = 0;
    let failed = false;
    const fail = () => { if (failed) return; failed = true; this._dictAudio = null; fallback(); };
    const playNext = () => {
      if (failed || idx >= urls.length) { if (!failed) this._dictAudio = null; return; }
      try {
        const audio = new Audio(urls[idx++]);
        this._dictAudio = audio;
        audio.onerror = fail;
        audio.onended = () => { if (!failed) playNext(); };
        const p = audio.play();
        if (p && typeof p.catch === 'function') p.catch(fail);
      } catch { fail(); }
    };
    playNext();
  }

  speakDictText(text, lang) {
    try {
      if (!text || !('speechSynthesis' in window)) return;
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(String(text));
      u.lang = lang || 'zh-CN';
      u.rate = String(u.lang).startsWith('en') ? 0.9 : 0.82;
      this._dictSpeaking = true;
      u.onend = () => { this._dictSpeaking = false; };
      u.onerror = () => { this._dictSpeaking = false; };
      window.speechSynthesis.speak(u);
    } catch { /* ignore */ }
  }

  stopDictAudio() {
    try { if (this._dictAudio) { this._dictAudio.pause(); this._dictAudio = null; } } catch { /* ignore */ }
    try {
      if (this._dictSpeaking && 'speechSynthesis' in window) {
        this._dictSpeaking = false;
        window.speechSynthesis.cancel();
      }
    } catch { /* ignore */ }
  }

  closeDictPopover() {
    const pop = $('dictPopover');
    if (pop) pop.hidden = true;
    this.stopDictAudio();
    this._dictSeq = (this._dictSeq || 0) + 1;
    this._dictAnchor = null;
    this._dictSourceText = '';
  }

  // ---------- 灯箱 ----------
  openLightbox(src, caption = '') {
    if (!src) return;
    this._lbState = { scale: 1, tx: 0, ty: 0 };
    this._lbPointers.clear();
    const img = $('lightboxImg');
    img.src = src;
    img.style.transform = 'translate(0px, 0px) scale(1)';
    $('lightboxCaption').textContent = caption || '';
    $('lightboxCaption').hidden = !caption;
    $('imageLightbox').hidden = false;
    $('selectionToolbar').hidden = true;
    this.closeHighlightPopover();
    this.closeFootnote();
    this.closeDictPopover();
  }
  closeLightbox() {
    const lb = $('imageLightbox');
    if (!lb) return;
    lb.hidden = true;
    $('lightboxImg')?.removeAttribute('src');
    this._lbState = null;
    this._lbPointers.clear();
  }
  _applyLightbox() {
    const s = this._lbState;
    if (!s) return;
    $('lightboxImg').style.transform = `translate(${s.tx.toFixed(1)}px, ${s.ty.toFixed(1)}px) scale(${s.scale.toFixed(3)})`;
  }
  zoomLightbox(factor) {
    if (!this._lbState) return;
    this._lbState.scale = clamp(this._lbState.scale * factor, 0.2, 8);
    this._applyLightbox();
  }
  resetLightbox() {
    if (!this._lbState) return;
    this._lbState = { scale: 1, tx: 0, ty: 0 };
    this._applyLightbox();
  }
  onLightboxWheel(e) {
    if ($('imageLightbox').hidden) return;
    e.preventDefault();
    this.zoomLightbox(e.deltaY < 0 ? 1.12 : 0.9);
  }
  onLightboxPointerDown(e) {
    if (e.target.tagName !== 'IMG') return;
    e.preventDefault();
    try { $('imageLightbox').setPointerCapture(e.pointerId); } catch { /* ignore */ }
    this._lbPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  }
  onLightboxPointerMove(e) {
    if (!this._lbPointers.has(e.pointerId) || !this._lbState) return;
    const prev = this._lbPointers.get(e.pointerId);
    const cur = { x: e.clientX, y: e.clientY };
    const before = [...this._lbPointers.values()];
    const beforeDist = before.length === 2 ? Math.hypot(before[0].x - before[1].x, before[0].y - before[1].y) : 0;
    const beforeMid = before.length === 2 ? { x: (before[0].x + before[1].x) / 2, y: (before[0].y + before[1].y) / 2 } : null;
    this._lbPointers.set(e.pointerId, cur);
    const after = [...this._lbPointers.values()];
    if (after.length === 1) {
      this._lbState.tx += cur.x - prev.x;
      this._lbState.ty += cur.y - prev.y;
    } else if (after.length === 2) {
      const afterDist = Math.hypot(after[0].x - after[1].x, after[0].y - after[1].y);
      if (beforeDist > 0) this._lbState.scale = clamp(this._lbState.scale * (afterDist / beforeDist), 0.2, 8);
      if (beforeMid) {
        const mid = { x: (after[0].x + after[1].x) / 2, y: (after[0].y + after[1].y) / 2 };
        this._lbState.tx += mid.x - beforeMid.x;
        this._lbState.ty += mid.y - beforeMid.y;
      }
    }
    this._applyLightbox();
  }
  onLightboxPointerUp(e) {
    this._lbPointers.delete(e.pointerId);
    try { $('imageLightbox').releasePointerCapture(e.pointerId); } catch { /* ignore */ }
  }
  async _patchHighlight(id, payload, okMsg, failLabel) {
    if (!id) return null;
    try {
      const item = await api.patch(`/api/books/${this.bookId}/highlights/${id}`, payload);
      const idx = (this.book.highlights || []).findIndex(h => h.id === id);
      if (idx >= 0) this.book.highlights[idx] = item;
      this.refreshHighlights();
      this.renderNotes();
      if (this.popoverHighlightId === id) this._syncHighlightPopover(item);
      if (okMsg) this.ctx.toast(okMsg);
      return item;
    } catch (err) {
      this.ctx.toast(`${failLabel || '更新失败'}：${err.message}`, true);
      return null;
    }
  }
  async setHighlightColor(id, color) {
    if (!id || !color) return;
    await this._patchHighlight(id, { color }, `${HL_COLOR_LABELS[color] || ''}色 · 颜色已更新`, '改色失败');
  }
  async setHighlightStyle(id, style) {
    if (!id || !style) return;
    await this._patchHighlight(id, { style }, `已改为${HL_STYLE_LABELS[style] || '新样式'}`, '切换样式失败');
  }
  async toggleHighlightStar(id) {
    const item = (this.book.highlights || []).find(h => h.id === id);
    if (!item) return;
    const starred = !item.starred;
    const updated = await this._patchHighlight(id, { starred }, starred ? '已标星，将在笔记面板置顶' : '已取消星标', '标星失败');
    if (updated && this.popoverHighlightId === id) this._syncHighlightPopover(updated);
  }
  async copyHighlight(id) {
    const h = (this.book.highlights || []).find(x => x.id === id);
    if (!h) return;
    const lines = [];
    if (h.text) lines.push(h.text);
    if (h.note) lines.push(`笔记：${h.note}`);
    const tags = hlTagsOf(h);
    if (tags.length) lines.push(`标签：${tags.map(t => `#${t}`).join(' ')}`);
    if (!lines.length) return;
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      this.ctx.toast('已复制摘录与笔记');
    } catch { this.ctx.toast('复制失败', true); }
  }
  async removeHighlight(id, opts = {}) {
    const item = (this.book.highlights || []).find(h => h.id === id);
    if (!item) return null;
    try {
      await api.delete(`/api/books/${this.bookId}/highlights/${id}`);
      this.book.highlights = this.book.highlights.filter(h => h.id !== id);
      this.renderNotes();
      this.closeHighlightPopover();
      this.refreshHighlights();
      if (!opts.silent) {
        this._pushDeleted('highlight', [item]);
        this.ctx.toast('已删除标注 / 笔记', false, { label: '撤销', onClick: () => this.undoDelete() });
      }
      return item;
    } catch (err) {
      this.ctx.toast(`删除失败：${err.message}`, true);
      return null;
    }
  }
  async removeBookmark(id) {
    const item = (this.book.bookmarks || []).find(b => b.id === id);
    if (!item) return;
    try {
      await api.delete(`/api/books/${this.bookId}/bookmarks/${id}`);
      this.book.bookmarks = this.book.bookmarks.filter(b => b.id !== id);
      this.renderBookmarks();
      this._pushDeleted('bookmark', [item]);
      this.ctx.toast('已删除书签', false, { label: '撤销', onClick: () => this.undoDelete() });
    } catch (err) { this.ctx.toast(`删除失败：${err.message}`, true); }
  }
  clearAllHighlights() {
    const items = (this.book.highlights || []).slice();
    if (!items.length) { this.ctx.toast('当前没有可清空的标注', true); return; }
    this.confirmAction('清空全部标注',
      `将删除本书全部 ${items.length} 条标注（高亮 / 下划线 / 波浪线 / 删除线）与笔记。删除后可点提示条上的「撤销」或按 Ctrl + Z 恢复。`,
      '全部删除', async () => {
        try {
          const res = await api.post(`/api/books/${this.bookId}/highlights/bulk-delete`, { ids: items.map(h => h.id) });
          this.book.highlights = [];
          this.renderNotes();
          this.refreshHighlights();
          this._pushDeleted('highlight', res.items?.length ? res.items : items);
          this.ctx.toast(`已清空 ${items.length} 条标注`, false, { label: '撤销', onClick: () => this.undoDelete() });
        } catch (err) { this.ctx.toast(`清空失败：${err.message}`, true); }
      });
  }
  async undoDelete() {
    const snap = this.deletedStack.pop();
    if (!snap || !snap.items?.length) return;
    try {
      if (snap.kind === 'bookmark') {
        for (const b of snap.items) {
          const item = await api.post(`/api/books/${this.bookId}/bookmarks`, {
            chapterIndex: b.chapterIndex, spineIndex: b.spineIndex, title: b.title,
            excerpt: b.excerpt, scrollRatio: b.scrollRatio, page: b.page
          });
          this.book.bookmarks.push(item);
        }
        this.renderBookmarks();
      } else {
        const res = await api.post(`/api/books/${this.bookId}/highlights/restore`, { items: snap.items });
        for (const it of (res.items || [])) {
          if (!this.book.highlights.some(h => h.id === it.id)) this.book.highlights.push(it);
        }
        this.renderNotes();
        this.refreshHighlights();
      }
      this.ctx.toast(`已恢复 ${snap.items.length} 条`);
    } catch (err) { this.ctx.toast(`撤销失败：${err.message}`, true); }
  }
  confirmAction(title, text, okLabel, fn) {
    $('confirmTitle').textContent = title;
    $('confirmText').textContent = text;
    $('confirmOkBtn').textContent = okLabel;
    this._confirmFn = fn;
    $('confirmModal').hidden = false;
  }
  exportNotes(format = 'md') {
    const items = this._filteredNotes();
    if (!items.length) { this.ctx.toast('当前没有可导出的笔记', true); return; }
    const safeTitle = (this.book.title || '笔记').replace(/[\\/:*?"<>|]/g, '_');
    const now = new Date().toLocaleString('zh-CN');
    const author = this.book.author || '未知';
    const chapterOf = (h) => this.book.chapters[h.chapterIndex]?.title || '未分章';
    if (format === 'md') {
      const lines = [`# ${this.book.title} · 笔记与标注`, '', `> 作者：${author} · 导出时间：${now}`, ''];
      for (const [i, h] of items.entries()) {
        lines.push(`## ${i + 1}. ${chapterOf(h)}`, '');
        lines.push(`*样式：${HL_STYLE_LABELS[hlStyleOf(h)]}${h.starred ? ' · ★ 星标' : ''}${h.createdAt ? ` · ${formatNoteTime(h.createdAt)}` : ''}*`, '');
        if (h.text) lines.push(`> ${h.text.replace(/\n/g, '\n> ')}`, '');
        if (h.note) lines.push(`**笔记**：${h.note}`, '');
        const tags = hlTagsOf(h);
        if (tags.length) lines.push(`**标签**：${tags.map(t => `#${t}`).join(' ')}`, '');
        lines.push('---', '');
      }
      const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${safeTitle}-笔记.md`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      this.ctx.toast('笔记已导出为 Markdown');
      return;
    }
    const body = items.map((h, i) => {
      const noteHtml = h.note ? `<div class="note">${h.note.split('\n').map(l => `<div><strong>笔记：</strong>${escapeHtml(l)}</div>`).join('')}</div>` : '';
      const quote = h.text ? `<blockquote>${escapeHtml(h.text)}</blockquote>` : '';
      const tags = hlTagsOf(h);
      const meta = `<div class="meta2">${HL_STYLE_LABELS[hlStyleOf(h)]}${h.starred ? ' · ★ 星标' : ''}${tags.length ? ` · ${tags.map(t => `#${escapeHtml(t)}`).join(' ')}` : ''}${h.createdAt ? ` · ${escapeHtml(formatNoteTime(h.createdAt))}` : ''}</div>`;
      return `<div class="note-block"><h2>${i + 1}. ${escapeHtml(chapterOf(h))}</h2>${quote}${noteHtml}${meta}</div>`;
    }).join('');
    const docHtml = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escapeHtml(this.book.title)} · 笔记</title>
<style>
  body { font-family: "Songti SC", "SimSun", "Noto Serif SC", serif; line-height: 1.85; color: #222; font-size: 12pt; }
  h1 { font-size: 20pt; margin: 0 0 4pt; }
  .meta { color: #777; font-size: 9.5pt; margin: 0 0 18pt; }
  h2 { font-size: 13pt; margin: 16pt 0 6pt; padding-bottom: 3pt; border-bottom: 1px solid #ddd; }
  blockquote { margin: 6pt 0; padding: 6pt 10pt; border-left: 3px solid #2f6b59; background: #f3f7f5; color: #333; white-space: pre-wrap; }
  .note { margin: 5pt 0; color: #333; }
  .note strong { color: #2f6b59; }
  .meta2 { color: #777; font-size: 9pt; margin-top: 4pt; }
</style></head><body><h1>${escapeHtml(this.book.title)} · 笔记与标注</h1>
<p class="meta">作者：${escapeHtml(author)} · 导出时间：${escapeHtml(now)}</p>${body}</body></html>`;
    if (format === 'doc') {
      const wordHtml = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40"><head><meta charset="utf-8">${docHtml.slice(docHtml.indexOf('<style>'), docHtml.indexOf('</head>'))}</head><body>${docHtml.slice(docHtml.indexOf('<body>') + 6, docHtml.indexOf('</body>'))}</body></html>`;
      const blob = new Blob(['\ufeff', wordHtml], { type: 'application/msword;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${safeTitle}-笔记.doc`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      this.ctx.toast('笔记已导出为 Word 文档（.doc）');
      return;
    }
    if (format === 'pdf') {
      printHtmlDocument(docHtml);
      this.ctx.toast('已打开打印窗口，在“打印机 / 目标”中选择“另存为 PDF”即可');
    }
  }
  _captureHighlightAnchor() {
    return { scrollRatio: clamp(Number(this.scrollRatio) || 0, 0, 1), paginatedPage: Math.max(0, Number(this.paginatedPage) || 0), viewMode: this.settings.viewMode === 'scroll' ? 'scroll' : 'paginated' };
  }
  _applySavedPosition(anchor) {
    if (!anchor) return;
    const ratio = clamp(Number(anchor.scrollRatio) || 0, 0, 1);
    if (this.settings.viewMode === 'paginated') {
      const page = Number.isFinite(Number(anchor.paginatedPage)) ? Number(anchor.paginatedPage) : Math.round(ratio * Math.max(0, this.paginatedTotal - 1));
      this.paginatedPage = clamp(page, 0, Math.max(0, this.paginatedTotal - 1));
      this.scrollRatio = this.paginatedTotal > 1 ? this.paginatedPage / (this.paginatedTotal - 1) : 0;
      this.updatePagination();
    } else {
      const vp = $('chapterViewport');
      this.scrollRatio = ratio;
      requestAnimationFrame(() => { vp.scrollTop = Math.max(0, vp.scrollHeight - vp.clientHeight) * ratio; });
    }
    this.scheduleSave();
    // 自由笔记没有可高亮的正文；给一个短暂的定位反馈，避免“好像没反应”。
    const flash = $('pageFlash');
    if (flash) {
      flash.textContent = '已定位到笔记';
      flash.classList.add('show');
      clearTimeout(this._flashTimer);
      this._flashTimer = setTimeout(() => flash.classList.remove('show'), 1100);
    }
  }
  jumpToSaved(item) {
    if (!item) return;
    this.closeDrawer();
    this.pushHistory();
    if (this.type === 'reflowable') {
      this.loadChapter(item.chapterIndex, { scrollRatio: item.scrollRatio || 0, highlightText: item.text || '', highlightId: item.id, savedPosition: item.anchor || null });
    } else {
      this.goToPage(item.page || 1);
    }
  }
  async searchInBook() {
    const q = $('bookSearchInput').value.trim();
    const box = $('bookSearchResults');
    this.lastSearchQuery = q;
    if (!q) { box.innerHTML = ''; return; }
    box.innerHTML = '<div class="list-empty">搜索中…</div>';
    const { results } = await api.get(`/api/books/${this.bookId}/search?q=${encodeURIComponent(q)}`);
    if (!results.length) { box.innerHTML = '<div class="list-empty">没有找到匹配内容</div>'; return; }
    box.innerHTML = `<div class="search-nav"><button type="button" id="searchPrevBtn" class="btn btn-ghost btn-sm">上一处</button><span id="searchPos"></span><button type="button" id="searchNextBtn" class="btn btn-ghost btn-sm">下一处</button></div>` + results.map((r, i) => `
      <div class="search-result" data-i="${i}">
        <div class="sr-title">${escapeHtml(r.title)}</div>
        <div class="sr-snippet">${escapeHtml(r.snippet)}</div>
      </div>`).join('');
    let current = 0;
    const jump = (i) => {
      current = (i + results.length) % results.length;
      $('searchPos').textContent = `${current + 1} / ${results.length}`;
      this.closeDrawer();
      this.pushHistory();
      const r = results[current];
      if (this.type === 'pdf') this.goToPage(r.page);
      else this.loadChapter(r.chapterIndex, { highlightText: this.lastSearchQuery });
    };
    $('searchPos').textContent = `1 / ${results.length}`;
    $('searchPrevBtn').onclick = () => jump(current - 1);
    $('searchNextBtn').onclick = () => jump(current + 1);
    box.querySelectorAll('.search-result').forEach(el => {
      el.onclick = () => {
        jump(Number(el.dataset.i));
      };
    });
  }

  // ---------- 可重排阅读 ----------
  async fetchChapter(index) {
    const cache = this._chapterCache;
    if (!cache) return api.get(`/api/books/${this.bookId}/chapter/${index}`);
    if (cache.has(index)) {
      const value = cache.get(index);
      cache.delete(index);
      cache.set(index, value);
      return value;
    }
    // 同一章并发请求（预取 + 跨章补页 + 翻页）合并为一次网络请求
    if (!this._chapterPending) this._chapterPending = new Map();
    if (this._chapterPending.has(index)) return this._chapterPending.get(index);
    const pending = api.get(`/api/books/${this.bookId}/chapter/${index}`).then(data => {
      this._chapterPending.delete(index);
      cache.set(index, data);
      while (cache.size > 4) cache.delete(cache.keys().next().value);
      return data;
    }, err => {
      this._chapterPending.delete(index);
      throw err;
    });
    this._chapterPending.set(index, pending);
    return pending;
  }
  _prefetchChapter(index) {
    if (index < 0 || index >= (this.book?.chapters?.length || 0)) return;
    if (this._chapterCache.has(index)) return;
    this.fetchChapter(index).catch(() => {});
  }
  async loadChapter(index, opts = {}) {
    if (this.type !== 'reflowable') return;
    if (this._crossPageSelect || (this._pointStart && index !== this._pointStart.chapterIndex)) this.cancelCrossPageSelection();
    index = clamp(index, 0, this.book.chapters.length - 1);
    this.stopTts();
    this.stopAutoScroll();
    this.closeHighlightPopover();
    this.closeFootnote();
    this.selectionText = '';
    this.selectionRange = null;
    try { window.getSelection()?.removeAllRanges(); } catch { /* 忽略 */ }
    $('selectionToolbar').hidden = true;
    this.chapterIndex = index;
    const chapter = this.book.chapters[index];
    this.spineIndex = chapter.spineIndex;
    const content = $('chapterContent');
    let chapterData;
    try {
      chapterData = await this.fetchChapter(index);
    } catch (err) {
      content.innerHTML = `<div class="reader-error" role="alert"><strong>章节加载失败</strong><p>${escapeHtml(err?.message || '请检查网络后重试')}</p><button type="button" class="btn btn-primary" id="chapterRetryBtn">重新加载</button></div>`;
      $('chapterRetryBtn').onclick = () => this.loadChapter(index, opts);
      return;
    }
    const { html, css } = chapterData;
    content.innerHTML = `${css ? `<style>@layer book{${css}}</style>` : ''}${html || '<p>此章节暂无内容。</p>'}`;
    this._imageZoom = { scale: 1, tx: 0, ty: 0 };
    content.querySelectorAll('img').forEach(img => { img.draggable = false; img.loading = 'lazy'; });
    this._guardImages(content);
    $('readerChapterTitle').textContent = chapter.title;
    $('chapterIndicator').textContent = `${index + 1} / ${this.book.chapters.length}`;
    document.querySelectorAll('.toc-item').forEach((el, i) => el.classList.toggle('active', i === index));
    this.applyHighlights();
    // 预取后一章，翻到章节边界时更快
    this._prefetchChapter(index + 1);
    const vp = $('chapterViewport');
    if (this.settings.viewMode === 'paginated') {
      this.layoutPagedView();
      // 双页时如果末页对只有左页，用下一章开头填补右页，实现跨章无缝衔接
      if (this.isSpread() && index + 1 < this.book.chapters.length && this.columnCount % 2 === 1) {
        try {
          const next = await this.fetchChapter(index + 1);
          const bridge = document.createElement('div');
          bridge.className = 'chapter-bridge';
          const hasHeading = /<h[12][\s>]/i.test(next.html || '');
          bridge.innerHTML = `${hasHeading ? '' : `<h2 class="chapter-bridge-title">${escapeHtml(this.book.chapters[index + 1].title)}</h2>`}${next.html || ''}`;
          bridge.querySelectorAll('img').forEach(img => { img.draggable = false; img.loading = 'lazy'; });
          this._guardImages(bridge);
          content.appendChild(bridge);
          this.applyHighlights();
          this.columnCount = this.measureColumns();
        } catch { /* 预取失败不影响本章阅读 */ }
      }
      this.paginatedPage = 0;
      this.updatePagination();
      if (opts.page !== undefined) this.paginatedPage = clamp(opts.page, 0, this.paginatedTotal - 1);
      else if (opts.lastPage) this.paginatedPage = Math.max(0, this.paginatedTotal - 1);
      else if (opts.scrollRatio) this.paginatedPage = clamp(Math.round(opts.scrollRatio * (this.paginatedTotal - 1)), 0, this.paginatedTotal - 1);
      if (opts.anchor) this.locateAnchorInChapter(opts.anchor);
      else if (opts.highlightText || opts.highlightId) {
        if (!this.locateTextInChapter(opts.highlightText, opts.highlightId) && opts.savedPosition) this._applySavedPosition(opts.savedPosition);
      } else if (opts.savedPosition) this._applySavedPosition(opts.savedPosition);
      this.paginateStep(0);
      if (this._bookPageCounts?.length === this.book.chapters.length) {
        this._bookPageCounts[this.chapterIndex] = this.paginatedTotal;
        this._updateGlobalProgressUI();
      }
    } else {
      vp.scrollTop = 0;
      this._updateScrollChapterBar();
      requestAnimationFrame(() => {
        if (opts.anchor) {
          this.locateAnchorInChapter(opts.anchor);
        } else if (opts.selector) {
          const sel = opts.selector.startsWith('#') ? `[id="${opts.selector.slice(1)}"]` : opts.selector;
          try { content.querySelector(sel)?.scrollIntoView({ block: 'start' }); } catch { /* 忽略无效锚点 */ }
        } else if (opts.highlightText || opts.highlightId) {
          if (!this.locateTextInChapter(opts.highlightText, opts.highlightId) && opts.savedPosition) this._applySavedPosition(opts.savedPosition);
        } else if (opts.savedPosition) this._applySavedPosition(opts.savedPosition);
        else if (opts.scrollRatio) {
          const max = vp.scrollHeight - vp.clientHeight;
          if (max > 0) vp.scrollTop = max * opts.scrollRatio;
        }
        this._updateGlobalProgressUI();
      });
    }
    if (!this._bookPageCounts) this._scheduleBookPageCounts();
    if (this.type === 'reflowable' && document.body.classList.contains('immersive') && this._isImageOnlyChapter()) {
      requestAnimationFrame(() => {
        if (!document.body.classList.contains('immersive') || !this._isImageOnlyChapter()) return;
        this._fitImmersiveImageCover();
      });
    }
    this.scheduleSave();
  }
  locateTextInChapter(text, hid, flash = true) {
    const content = $('chapterContent');
    // 1) 已保存的标注 id 最精确，能区分同一段文字重复出现的位置。
    if (hid) {
      const marks = [...content.querySelectorAll(`mark[data-hid="${cssEsc(hid)}"]`)];
      if (marks.length) {
        this._focusLocatedElement(marks[0], marks);
        if (flash) {
          clearTimeout(this._hlFlashTimer);
          content.querySelectorAll('mark[data-hid].hl-flash').forEach(m => m.classList.remove('hl-flash'));
          marks.forEach(m => m.classList.add('hl-flash'));
          this._hlFlashTimer = setTimeout(() => content.querySelectorAll('mark[data-hid].hl-flash').forEach(m => m.classList.remove('hl-flash')), 1600);
        }
        return true;
      }
    }
    // 2) 旧标注没有可用 id 时按源文本定位；定位失败由调用方回退到保存页码。
    const needle = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    if (!needle) return false;
    const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (node.parentElement?.closest('style, script')) continue;
      const flat = node.nodeValue.replace(/\s+/g, ' ');
      const normIdx = flat.indexOf(needle.slice(0, 20));
      if (normIdx < 0) continue;
      // 空白折叠后索引与原文不同；在原文中找一个能覆盖该片段的起点，而不是用 -1。
      const probe = needle.slice(0, Math.min(8, needle.length));
      const start = Math.max(0, node.nodeValue.indexOf(probe));
      const range = document.createRange();
      try {
        range.setStart(node, start);
        range.setEnd(node, Math.min(node.nodeValue.length, start + needle.length));
      } catch { continue; }
      this._focusLocatedElement(null, [], range);
      const mark = document.createElement('span');
      mark.className = 'search-hit';
      try { range.surroundContents(mark); setTimeout(() => mark.replaceWith(...mark.childNodes), 2600); } catch { /* 跨节点时跳过临时高亮 */ }
      return true;
    }
    return false;
  }
  _focusLocatedElement(element, marks = [], range = null) {
    if (this.settings.viewMode === 'paginated') {
      const vp = $('chapterViewport');
      const { gap, pageWidth, spread } = this.getPageMetrics();
      const step = (pageWidth + gap) * (spread ? 2 : 1);
      const left = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--page-left')) || 24;
      $('chapterContent').style.transform = 'none';
      const rect = (element || range || marks[0]).getBoundingClientRect();
      this.paginatedPage = clamp(Math.floor((rect.left - vp.getBoundingClientRect().left - left) / step), 0, this.paginatedTotal - 1);
      this.updatePagination();
    } else {
      const target = element || marks[0] || range?.startContainer?.parentElement;
      try { target?.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch { /* 忽略 */ }
    }
  }
  stepChapter(delta) {
    if (this.type === 'reflowable') {
      const next = this.chapterIndex + delta;
      if (next < 0 || next >= this.book.chapters.length) {
        const atLast = next >= this.book.chapters.length;
        this.ctx.toast?.(atLast ? '已经是最后一章' : '已经是第一章');
        const el = $('pageFlash');
        if (el) {
          el.textContent = atLast ? '已经是最后一章' : '已经是第一章';
          el.classList.add('show');
          clearTimeout(this._flashTimer);
          this._flashTimer = setTimeout(() => el.classList.remove('show'), 1100);
        }
        const stage = $('readerStage');
        if (stage) {
          stage.classList.remove('edge-bump-prev', 'edge-bump-next');
          void stage.offsetWidth;
          stage.classList.add(atLast ? 'edge-bump-next' : 'edge-bump-prev');
          setTimeout(() => stage.classList.remove('edge-bump-prev', 'edge-bump-next'), 320);
        }
        return;
      }
      this.pushHistory();
      this.loadChapter(next, { scrollRatio: 0 });
    } else {
      this.pushHistory();
      this.goToPage(this.page + delta);
    }
  }
  getPageMetrics() {
    const css = getComputedStyle(document.documentElement);
    const gap = parseFloat(css.getPropertyValue('--page-gap')) || 56;
    const pageWidth = parseFloat(css.getPropertyValue('--page-width')) || this.settings.contentWidth || 760;
    return { gap, pageWidth, spread: this.isSpread() };
  }
  _updateScrollChapterBar() {
    const bar = $('scrollChapterBar');
    if (!bar) return;
    if (this.type !== 'reflowable' || this.settings.viewMode === 'paginated' || !this.book?.chapters?.length) {
      bar.hidden = true;
      return;
    }
    bar.hidden = false;
    const prevIdx = this.chapterIndex - 1;
    const nextIdx = this.chapterIndex + 1;
    const hasPrev = prevIdx >= 0;
    const hasNext = nextIdx < this.book.chapters.length;
    const nextTitle = hasNext ? (this.book.chapters[nextIdx]?.title || `第 ${nextIdx + 1} 章`) : '';
    bar.innerHTML = `
      <div class="scb-row">
        <button type="button" class="scb-btn" data-scb="prev"${hasPrev ? '' : ' disabled'}>← 上一章</button>
        <button type="button" class="scb-btn primary" data-scb="next"${hasNext ? '' : ' disabled'}>${hasNext ? `下一章：${escapeHtml(nextTitle)} →` : '已到最后一章'}</button>
      </div>
      <div class="scb-hint">${hasNext ? '继续上拉或点击按钮进入下一章' : '全书已读完'}</div>`;
    bar.onclick = (e) => {
      const btn = e.target.closest('button[data-scb]');
      if (!btn || btn.disabled) return;
      if (btn.dataset.scb === 'prev' && hasPrev) this.loadChapter(prevIdx, { scrollRatio: 0 });
      if (btn.dataset.scb === 'next' && hasNext) this.loadChapter(nextIdx, { scrollRatio: 0 });
    };
  }
  _updateRunningChrome(overridePage = null) {
    const head = $('pageRunningHead');
    const footL = $('pageFootLeft');
    const footR = $('pageFootRight');
    if (!head || !footL || !footR) return;
    if (this.type !== 'reflowable' || this.settings.viewMode !== 'paginated') return;
    const chTitle = this.book?.chapters?.[this.chapterIndex]?.title || '';
    const bookTitle = this.book?.title || '';
    head.textContent = chTitle || bookTitle;
    const curPage = overridePage !== null ? clamp(overridePage, 0, Math.max(0, this.paginatedTotal - 1)) : this.paginatedPage;
    const counts = this._bookPageCounts;
    if (counts?.length === this.book?.chapters?.length) {
      let before = 0;
      for (let i = 0; i < this.chapterIndex; i++) before += Math.max(1, counts[i] || 1);
      const total = counts.reduce((s, n) => s + Math.max(1, n || 1), 0);
      const idx = clamp(before + curPage, 0, Math.max(0, total - 1));
      const pct = total > 1 ? Math.round((idx / (total - 1)) * 100) : 0;
      footL.textContent = `本章 ${curPage + 1}/${this.paginatedTotal}`;
      footR.textContent = `${idx + 1} / ${total} · ${pct}%`;
    } else {
      const totalCh = Math.max(1, this.book?.chapters?.length || 1);
      const chRatio = this.paginatedTotal > 1 ? curPage / (this.paginatedTotal - 1) : 0;
      const estPct = Math.round(((this.chapterIndex + chRatio) / totalCh) * 100);
      footL.textContent = `第 ${this.chapterIndex + 1}/${totalCh} 章`;
      footR.textContent = `${curPage + 1} / ${this.paginatedTotal} 页 · ${clamp(estPct, 0, 100)}%`;
    }
  }
  updatePagination() {
    if (this.type !== 'reflowable' || this.settings.viewMode !== 'paginated') {
      this.paginatedTotal = 1;
      return;
    }
    const el = $('chapterContent');
    const { gap, pageWidth, spread } = this.getPageMetrics();
    const cols = this.columnCount || 1;
    this.paginatedTotal = spread ? Math.max(1, Math.ceil(cols / 2)) : cols;
    this.paginatedPage = clamp(this.paginatedPage, 0, this.paginatedTotal - 1);
    const offset = this.paginatedPage * (pageWidth + gap) * (spread ? 2 : 1);
    el.style.transform = `translate3d(-${offset}px, 0, 0)`;
    $('chapterIndicator').textContent = `第 ${this.paginatedPage + 1}/${this.paginatedTotal} ${spread ? '跨页' : '页'}`;
    this._updateGlobalProgressUI();
    this._updateRunningChrome();
  }
  _globalPageInfoForRatio(ratio) {
    const counts = this._bookPageCounts;
    if (!counts?.length) return null;
    const total = counts.reduce((sum, n) => sum + Math.max(1, n || 1), 0);
    return { index: clamp(Math.round(clamp(ratio, 0, 1) * Math.max(0, total - 1)), 0, Math.max(0, total - 1)), total };
  }
  _globalPageInfo() {
    if (this.type !== 'reflowable') return { index: Math.max(0, this.page - 1), total: Math.max(1, this.book.pageCount || 1) };
    const counts = this._bookPageCounts;
    if (!counts?.length || counts.length !== this.book.chapters.length) return null;
    const total = counts.reduce((sum, n) => sum + Math.max(1, n || 1), 0);
    let before = 0;
    for (let i = 0; i < this.chapterIndex; i++) before += Math.max(1, counts[i] || 1);
    const chapterPages = Math.max(1, counts[this.chapterIndex] || 1);
    const within = this.settings.viewMode === 'paginated'
      ? this.paginatedPage
      : Math.round(clamp(this.scrollRatio || 0, 0, 1) * Math.max(0, chapterPages - 1));
    return { index: clamp(before + within, 0, Math.max(0, total - 1)), total };
  }
  _updateGlobalProgressUI() {
    const info = this._globalPageInfo();
    if (!info) return;
    const ratio = info.total > 1 ? info.index / (info.total - 1) : 0;
    $('progressFill').style.width = `${(ratio * 100).toFixed(1)}%`;
    $('statusRight').textContent = `${Math.round(ratio * 100)}%`;
    if (this.type === 'reflowable' && this._bookPageCounts && this.settings.viewMode === 'paginated') {
      $('chapterIndicator').textContent = `第 ${info.index + 1} / ${info.total} 页`;
      this._updateRunningChrome();
    }
  }
  _scheduleBookPageCounts() {
    if (this.type !== 'reflowable') return;
    clearTimeout(this._bookPagesTimer);
    const token = ++this._bookPagesToken;
    this._bookPagesTimer = setTimeout(() => { void this._buildBookPageCounts(token); }, 220);
  }
  async _buildBookPageCounts(token) {
    if (token !== this._bookPagesToken || this.type !== 'reflowable' || !this.book?.chapters?.length) return;
    const viewport = $('chapterViewport');
    if (!viewport) return;
    const { pageWidth } = this.getPageMetrics();
    const spread = this.settings.viewMode === 'paginated' && this.isSpread();
    const cssRoot = getComputedStyle(document.documentElement);
    const pageHeight = parseFloat(cssRoot.getPropertyValue('--page-height')) || 485;
    const signature = [this.bookId, this.book.chapters.length, pageWidth, pageHeight, spread, this.settings.fontSize, this.settings.lineHeight, this.settings.paragraphSpacing, this.settings.viewMode].join('|');
    if (this._bookPageCounts && this._bookPagesSignature === signature) return;
    this._bookPagesSignature = signature;
    const probe = document.createElement('div');
    probe.className = 'chapter-content measuring';
    probe.setAttribute('aria-hidden', 'true');
    probe.style.cssText = `position:absolute;left:0;top:0;visibility:hidden;pointer-events:none;z-index:-1;contain:layout style;max-width:none;margin:0;width:${pageWidth}px;height:auto;overflow:visible;column-count:1;column-width:auto;transform:none!important;transition:none!important;`;
    viewport.appendChild(probe);
    const counts = [];
    let sliceStart = performance.now();
    try {
      for (let i = 0; i < this.book.chapters.length; i++) {
        if (token !== this._bookPagesToken) return;
        // 正在拖拽或播放翻页动画时主动挂起让出主线程，杜绝大体积 EPUB 后台排版掉帧
        while ((this._turning || this._drag) && token === this._bookPagesToken) {
          await new Promise(resolve => setTimeout(resolve, 90));
          sliceStart = performance.now();
        }
        if (token !== this._bookPagesToken) return;
        const data = await this.fetchChapter(i);
        if (token !== this._bookPagesToken) return;
        probe.innerHTML = `${data.css ? `<style>@layer book{${data.css}}</style>` : ''}${data.html || '<p></p>'}`;
        const images = probe.querySelectorAll('img');
        const copy = probe.cloneNode(true);
        copy.querySelectorAll('style, script').forEach(el => el.remove());
        const imageOnly = images.length === 1 && copy.textContent.replace(/\s+/g, '').length < 20;
        const cols = imageOnly ? 1 : Math.max(1, Math.ceil((probe.scrollHeight - 2) / pageHeight));
        counts.push(spread ? Math.ceil(cols / 2) : cols);
        if (performance.now() - sliceStart > 5) {
          await new Promise(resolve => setTimeout(resolve, 12));
          sliceStart = performance.now();
        }
      }
    } catch { this._bookPagesSignature = ''; return; } finally { probe.remove(); }
    if (token !== this._bookPagesToken) return;
    if (this.settings.viewMode === 'paginated' && counts[this.chapterIndex]) counts[this.chapterIndex] = this.paginatedTotal;
    this._bookPageCounts = counts;
    this._updateGlobalProgressUI();
    if (!$('noteModal')?.hidden) return;
    this.scheduleSave();
  }
  paginateStep(delta) {
    if (this.type !== 'reflowable' || this.settings.viewMode !== 'paginated') return;
    const next = this.paginatedPage + delta;
    if (next < 0) {
      if (this.chapterIndex > 0) this._lastChapterLoad = this.loadChapter(this.chapterIndex - 1, { lastPage: true });
      return;
    }
    if (next >= this.paginatedTotal) {
      if (this.chapterIndex + 1 < this.book.chapters.length) this._lastChapterLoad = this.loadChapter(this.chapterIndex + 1);
      return;
    }
    this._lastChapterLoad = null;
    this.paginatedPage = next;
    this.updatePagination();
    this.scrollRatio = this.paginatedTotal > 1 ? this.paginatedPage / (this.paginatedTotal - 1) : 0;
    this.scheduleSave();
  }

  // ---------- 选区 / 高亮 / 笔记 ----------
  _contentTextNodes(content) {
    const nodes = [];
    let text = '';
    const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const len = node.nodeValue.length;
      nodes.push({ node, start: text.length, end: text.length + len });
      text += node.nodeValue;
    }
    return { nodes, text };
  }
  _rangeOffset(root, container, offset) {
    try {
      const r = document.createRange();
      r.selectNodeContents(root);
      r.setEnd(container, offset);
      return r.toString().length;
    } catch { return null; }
  }
  _buildQuote(range, text) {
    if (!range) return null;
    const content = $('chapterContent');
    if (!content || !content.contains(range.startContainer) || !content.contains(range.endContainer)) return null;
    const start = this._rangeOffset(content, range.startContainer, range.startOffset);
    const end = this._rangeOffset(content, range.endContainer, range.endOffset);
    if (start == null || end == null || end <= start || start < 0) return null;
    const info = this._contentTextNodes(content);
    if (end > info.text.length) return null;
    const raw = info.text.slice(start, end);
    const norm = (v) => String(v || '').replace(/\s+/g, ' ').trim();
    // 用选区原文校验偏移，确保 Range.toString 与文本节点拼接的口径一致
    if (text && norm(raw) !== norm(text)) return null;
    let occurrence = 0;
    const probe = raw.length > 80 ? raw.slice(0, 80) : raw;
    if (probe) {
      let from = 0;
      while (true) {
        const idx = info.text.indexOf(probe, from);
        if (idx < 0 || idx >= start) break;
        occurrence++;
        from = idx + Math.max(1, probe.length);
      }
    }
    return {
      start,
      end,
      prefix: info.text.slice(Math.max(0, start - 24), start),
      suffix: info.text.slice(end, end + 24),
      occurrence
    };
  }
  cancelCrossPageSelection() {
    this._crossPageSelect = null;
    this._crossPageSameSpreadArm = false;
    this._pointStart = null;
    $('crossPageBanner').hidden = true;
  }
  _continueCrossPageTurn(direction) {
    const state = this._crossPageSelect;
    if (!state || state.direction !== direction || this._turning) return false;
    const withinChapter = direction > 0 ? this.paginatedPage + 1 < this.paginatedTotal : this.paginatedPage > 0;
    if (!withinChapter) return false;
    this._crossPageSameSpreadArm = false;
    this.turnPage(direction);
    return true;
  }
  setSelectionStartPoint() {
    if (this.type !== 'reflowable') return;
    const range = this.selectionRange || (window.getSelection()?.rangeCount ? window.getSelection().getRangeAt(0) : null);
    if (!range || range.collapsed || !$('chapterContent').contains(range.startContainer)) {
      this.ctx.toast?.('请先选中作为起点的文字', true); return;
    }
    this.cancelCrossPageSelection();
    this._pointStart = {
      container: range.startContainer, offset: range.startOffset,
      chapterIndex: this.chapterIndex, spineIndex: this.spineIndex,
      page: this.paginatedPage
    };
    $('selectionToolbar').hidden = true;
    window.getSelection()?.removeAllRanges();
    this.selectionText = ''; this.selectionRange = null; this.selectionAnchor = null;
    const banner = $('crossPageBanner');
    banner.querySelector('span').textContent = '起点已记录 · 前往结束位置，选中结尾文字后点「设终点」';
    banner.hidden = false;
    const flash = $('pageFlash');
    if (flash) { flash.textContent = '起点已记录'; flash.classList.add('show'); clearTimeout(this._flashTimer); this._flashTimer = setTimeout(() => flash.classList.remove('show'), 900); }
  }
  setSelectionEndPoint() {
    if (this.type !== 'reflowable') return;
    const start = this._pointStart;
    if (!start) { this.ctx.toast?.('请先选中开头文字并点「设起点」', true); return; }
    if (start.chapterIndex !== this.chapterIndex || start.spineIndex !== this.spineIndex || !$('chapterContent').contains(start.container)) {
      this.cancelCrossPageSelection();
      this.ctx.toast?.('起点不在当前章节，请在同章节内选择终点', true); return;
    }
    const range = this.selectionRange || (window.getSelection()?.rangeCount ? window.getSelection().getRangeAt(0) : null);
    if (!range || range.collapsed || !$('chapterContent').contains(range.startContainer)) {
      this.ctx.toast?.('请先选中结尾文字，再点「设终点」', true); return;
    }
    const content = $('chapterContent');
    const p = this._rangeOffset(content, start.container, start.offset);
    const a = this._rangeOffset(content, range.startContainer, range.startOffset);
    const b = this._rangeOffset(content, range.endContainer, range.endOffset);
    if (p == null || a == null || b == null) { this.ctx.toast?.('无法连接这两个位置，请重新选择', true); return; }
    const forward = b > p;
    if (!forward && a >= p) { this.ctx.toast?.('终点与起点重合，请重新选择结尾文字', true); return; }
    const old = this._crossPageSelect;
    this._crossPageSelect = forward
      ? { startContainer: start.container, startOffset: start.offset, direction: 1 }
      : { endContainer: start.container, endOffset: start.offset, direction: -1 };
    const merged = this._mergeCrossPageRange(range);
    this._crossPageSelect = old;
    if (!merged) { this.ctx.toast?.('无法连接这两个位置，请重新选择', true); return; }
    this.cancelCrossPageSelection();
    const sel = window.getSelection();
    sel.removeAllRanges(); sel.addRange(merged);
    this.onSelection({ target: document });
    const flash = $('pageFlash');
    if (flash) { flash.textContent = '已连接起止点'; flash.classList.add('show'); clearTimeout(this._flashTimer); this._flashTimer = setTimeout(() => flash.classList.remove('show'), 900); }
  }
  _completeCrossPageAtPoint(x, y) {
    if (!this._crossPageSelect) return false;
    try {
      const caret = document.caretRangeFromPoint?.(x, y);
      const sel = window.getSelection();
      if (caret && $('chapterContent').contains(caret.startContainer)) {
        const end = document.createRange();
        end.setStart(caret.startContainer, caret.startOffset);
        end.collapse(true);
        const merged = this._mergeCrossPageRange(end);
        if (merged) {
          this._crossPageSelect = null;
          this._crossPageSameSpreadArm = false;
          $('crossPageBanner').hidden = true;
          sel.removeAllRanges();
          sel.addRange(merged);
          this.onSelection({ target: document });
          return true;
        }
      }
    } catch { /* 保留续选状态，允许换一个位置重试 */ }
    return false;
  }
  _armCrossPageFromMouseSelection(direction = 1, turn = true, sameSpread = false) {
    const sel = window.getSelection();
    if (this._crossPageSelect || this.settings.viewMode !== 'paginated') return;
    const withinChapter = direction > 0 ? this.paginatedPage + 1 < this.paginatedTotal : this.paginatedPage > 0;
    if (turn && !withinChapter) return;
    const range = sel?.rangeCount ? sel.getRangeAt(0) : null;
    const hasLive = range && !range.collapsed && $('chapterContent').contains(range.startContainer);
    if (direction < 0) {
      const end = (!sameSpread && hasLive) ? { container: range.endContainer, offset: range.endOffset } : this._mouseSelectAnchor;
      if (!end || !$('chapterContent').contains(end.container)) return;
      this._crossPageSelect = { endContainer: end.container, endOffset: end.offset, direction: -1, startPage: this.paginatedPage };
    } else {
      const start = hasLive ? { container: range.startContainer, offset: range.startOffset } : this._mouseSelectAnchor;
      if (!start || !$('chapterContent').contains(start.container)) return;
      this._crossPageSelect = { startContainer: start.container, startOffset: start.offset, direction: 1, startPage: this.paginatedPage };
    }
    this._crossPageSameSpreadArm = Boolean(sameSpread);
    $('selectionToolbar').hidden = true;
    sel?.removeAllRanges();
    this.selectionText = '';
    this.selectionRange = null;
    this.selectionAnchor = null;
    const banner = $('crossPageBanner');
    banner.querySelector('span').textContent = sameSpread
      ? (direction < 0 ? '已记住右页结尾 · 在左页松开或单击开头即可接上' : '已记住左页起点 · 在右页松开或单击结尾即可接上')
      : (direction < 0 ? '已记住结尾 · 在本页单击开头位置或拖选开头文字即可接上' : '已记住起点 · 在本页单击结尾位置或拖选结尾文字即可接上');
    banner.hidden = false;
    if (turn) this.turnPage(direction);
  }
  beginCrossPageSelection() {
    if (this.type !== 'reflowable' || this.settings.viewMode !== 'paginated') {
      this.ctx.toast?.('上下滚动模式可以直接拖动选区跨页', true);
      return;
    }
    const sel = window.getSelection();
    if (!sel?.rangeCount) return;
    const range = sel.getRangeAt(0);
    if (range.collapsed || !$('chapterContent').contains(range.startContainer)) return;
    if (this.paginatedPage + 1 >= this.paginatedTotal) {
      this.ctx.toast?.('已是本章最后一页；请从还有下一页的位置开始跨页选择', true);
      return;
    }
    this._crossPageSelect = {
      startContainer: range.startContainer,
      startOffset: range.startOffset,
      direction: 1,
      startPage: this.paginatedPage
    };
    $('selectionToolbar').hidden = true;
    sel.removeAllRanges();
    this.selectionText = '';
    this.selectionRange = null;
    this.selectionAnchor = null;
    const banner = $('crossPageBanner');
    const mobile = window.matchMedia?.('(pointer: coarse)').matches;
    banner.querySelector('span').textContent = mobile
      ? '已记住起点 · 翻到本页后，长按并拖选结尾文字即可接上'
      : '已记住起点 · 翻到本页后，单击结尾位置或拖选结尾文字即可接上';
    banner.hidden = false;
    this.turnPage(1);
  }
  _mergeCrossPageRange(current) {
    const saved = this._crossPageSelect;
    const content = $('chapterContent');
    if (!saved || !current) return null;
    if (saved.direction === -1) {
      if (!content?.contains(saved.endContainer)) return null;
      const end = this._rangeOffset(content, saved.endContainer, saved.endOffset);
      const a = this._rangeOffset(content, current.startContainer, current.startOffset);
      const b = this._rangeOffset(content, current.endContainer, current.endOffset);
      if (end == null || a == null || b == null || Math.min(a, b) >= end) return null;
      const pick = current.startContainer === current.endContainer && current.startOffset === current.endOffset
        ? { node: current.startContainer, offset: current.startOffset }
        : (a <= b ? { node: current.startContainer, offset: current.startOffset } : { node: current.endContainer, offset: current.endOffset });
      const union = document.createRange();
      try { union.setStart(pick.node, pick.offset); union.setEnd(saved.endContainer, saved.endOffset); } catch { return null; }
      return union;
    }
    if (!content?.contains(saved.startContainer)) return null;
    const start = this._rangeOffset(content, saved.startContainer, saved.startOffset);
    const curStart = this._rangeOffset(content, current.startContainer, current.startOffset);
    const curEnd = this._rangeOffset(content, current.endContainer, current.endOffset);
    if (start == null || curStart == null || curEnd == null || curEnd <= start) return null;
    const endPos = curStart > curEnd
      ? { node: current.startContainer, offset: current.startOffset }
      : { node: current.endContainer, offset: current.endOffset };
    const union = document.createRange();
    try {
      union.setStart(saved.startContainer, saved.startOffset);
      union.setEnd(endPos.node, endPos.offset);
    } catch { return null; }
    return union;
  }
  onSelection(e) {
    if (this.type !== 'reflowable') return;
    if (e.target.closest?.('#selectionToolbar, #highlightPopover, .modal-overlay')) return;
    // 写笔记时输入框会夺走焦点并令原生选区折叠；此时保留进入弹窗前的选区快照。
    if (!$('noteModal').hidden) return;
    const sel = window.getSelection();
    if (this._crossPageSelect && sel?.rangeCount && !sel.isCollapsed) {
      const merged = this._mergeCrossPageRange(sel.getRangeAt(0));
      if (merged) {
        this._crossPageSelect = null;
        $('crossPageBanner').hidden = true;
        sel.removeAllRanges();
        sel.addRange(merged);
      }
    }
    const text = sel?.toString().trim() || '';
    if (!text || !$('chapterContent').contains(sel.anchorNode)) {
      this._setNativeSelectionMenuSuppressed(false);
      $('selectionToolbar').hidden = true;
      // 选区消失后清掉旧文本，避免“朗读 / 写笔记”误用上一次的选区
      this.selectionText = '';
      this.selectionRange = null;
      this.selectionAnchor = null;
      return;
    }
    this.selectionRange = sel.getRangeAt(0).cloneRange();
    this._setNativeSelectionMenuSuppressed(true);
    this.selectionText = text;
    this.selectionAnchor = this._buildQuote(this.selectionRange, text);
    const rect = this.selectionRange.getBoundingClientRect();
    const bar = $('selectionToolbar');
    this._syncSelectionToolbar();
    bar.hidden = false;
    const left = clamp(rect.left + rect.width / 2 - bar.offsetWidth / 2, 10, window.innerWidth - bar.offsetWidth - 10);
    const top = Math.max(64, rect.top - bar.offsetHeight - 10);
    bar.style.left = `${left}px`;
    bar.style.top = `${top}px`;
  }
  _setNativeSelectionMenuSuppressed(suppressed) {
    suppressed = !!suppressed;
    if (this._nativeMenuSuppression === suppressed || !this._nativeMenuModule) return;
    this._nativeMenuSuppression = suppressed;
    void this._nativeMenuModule.then(mod => mod?.setSelectionMenuSuppressed?.(suppressed)).catch(() => {});
  }
  _syncSelectionToolbar() {
    const showPoints = this.settings.viewMode === 'paginated' && this.paginatedTotal > 1;
    const startBtn = $('setSelectionStartBtn'), endBtn = $('setSelectionEndBtn');
    if (startBtn) { startBtn.hidden = !showPoints; startBtn.title = '把当前选区开头记为起始点'; }
    if (endBtn) {
      endBtn.hidden = !showPoints;
      endBtn.disabled = !this._pointStart;
      endBtn.title = this._pointStart ? '把当前选区结尾记为终点并连接起止点' : '请先设置起点';
    }
    const style = HL_STYLES.includes(this._markStyle) ? this._markStyle : 'highlight';
    document.querySelectorAll('#selectionToolbar .st-btn').forEach(btn => {
      const active = btn.dataset.style === style;
      btn.classList.toggle('active', active);
      btn.title = `${HL_STYLE_LABELS[btn.dataset.style] || ''}${active ? '（当前样式，点色点即按此样式添加）' : '（点击用最近颜色添加）'}`;
    });
    const color = HL_COLORS.includes(this._markColor) ? this._markColor : 'yellow';
    document.querySelectorAll('#selectionToolbar .hl-dot').forEach(dot => {
      const cur = dot.dataset.color === color;
      dot.classList.toggle('current', cur);
      dot.title = `${HL_COLOR_LABELS[dot.dataset.color] || ''}色${HL_STYLE_LABELS[style]}${cur ? '（最近使用）' : ''}`;
    });
  }
  async addHighlight(color, style = 'highlight') {
    if (!this.selectionText) return;
    const safeColor = HL_COLORS.includes(color) ? color : 'yellow';
    const safeStyle = HL_STYLES.includes(style) ? style : 'highlight';
    const quote = this.selectionAnchor || this._buildQuote(this.selectionRange, this.selectionText);
    try {
      const item = await api.post(`/api/books/${this.bookId}/highlights`, {
        chapterIndex: this.chapterIndex,
        spineIndex: this.spineIndex,
        text: this.selectionText,
        color: safeColor,
        style: safeStyle,
        quote
      });
      this.book.highlights = this.book.highlights || [];
      this.book.highlights.push(item);
      this._rememberMarkStyle(safeStyle, safeColor);
      $('selectionToolbar').hidden = true;
      window.getSelection()?.removeAllRanges();
      this.selectionText = '';
      this.selectionRange = null;
      this.selectionAnchor = null;
      this.applyHighlights();
      this.renderNotes();
      const label = safeStyle === 'highlight'
        ? `${HL_COLOR_LABELS[safeColor]}色高亮`
        : `${HL_COLOR_LABELS[safeColor]}色${HL_STYLE_LABELS[safeStyle]}`;
      this.ctx.toast(`已添加${label}`);
    } catch (err) {
      this.ctx.toast(`添加标注失败：${err.message}`, true);
    }
  }
  _rememberMarkStyle(style, color) {
    this._markStyle = HL_STYLES.includes(style) ? style : 'highlight';
    this._markColor = HL_COLORS.includes(color) ? color : 'yellow';
    try {
      localStorage.setItem('inkreader-mark-style', this._markStyle);
      localStorage.setItem('inkreader-mark-color', this._markColor);
    } catch { /* 忽略本地存储不可用 */ }
  }

  // ---------- 笔记弹窗（标签 / 星标 / 标注样式） ----------
  _renderNoteTagEditor() {
    const listEl = $('noteTagList');
    listEl.innerHTML = this._noteTags.map(t => `<span class="note-tag">#${escapeHtml(t)}<button type="button" data-rm-tag="${escapeAttr(t)}" title="移除标签">×</button></span>`).join('');
    const used = new Set(this._noteTags);
    const sugg = this._allHighlightTags().filter(t => !used.has(t)).slice(0, 8);
    const box = $('noteTagSuggest');
    box.innerHTML = sugg.length
      ? `<span class="note-suggest-label">常用标签</span>${sugg.map(t => `<button type="button" data-add-tag="${escapeAttr(t)}">+ ${escapeHtml(t)}</button>`).join('')}`
      : '';
    box.hidden = !sugg.length;
  }
  _addNoteTag(raw) {
    let added = false;
    for (const part of String(raw || '').split(/[,，、;；\n]+/)) {
      const tag = cleanTag(part);
      if (!tag || this._noteTags.includes(tag)) continue;
      if (this._noteTags.length >= HL_TAG_LIMIT) { this.ctx.toast(`最多添加 ${HL_TAG_LIMIT} 个标签`, true); break; }
      this._noteTags.push(tag);
      added = true;
    }
    if (added) this._renderNoteTagEditor();
  }
  _syncNoteCharCount() {
    $('noteCharCount').textContent = `${$('noteInput').value.length} / 2000`;
  }
  _syncNoteModalControls() {
    if (!HL_STYLES.includes(this._noteStyle)) this._noteStyle = 'highlight';
    if (!HL_COLORS.includes(this._noteColor)) this._noteColor = 'yellow';
    document.querySelectorAll('#noteStyleRow [data-nstyle]').forEach(btn => btn.classList.toggle('active', btn.dataset.nstyle === this._noteStyle));
    document.querySelectorAll('#noteColorRow [data-ncolor]').forEach(btn => btn.classList.toggle('active', btn.dataset.ncolor === this._noteColor));
    const quote = $('noteQuote');
    if (quote) {
      quote.innerHTML = this._noteQuoteText
        ? `<mark class="hl-${this._noteColor} mk-${this._noteStyle}">${escapeHtml(this._noteQuoteText)}</mark>`
        : '';
    }
  }
  openNoteModal(existing = null, free = false) {
    this.editingHighlightId = existing?.id || null;
    this.freeNoteMode = Boolean(free) || Boolean(existing && !existing.text);
    if (!existing && !this.selectionText && !free) return;
    this._pendingNoteSelection = (!existing && !this.freeNoteMode && this.selectionText)
      ? { text: this.selectionText, range: this.selectionRange, anchor: this.selectionAnchor }
      : null;
    const quoteText = this.freeNoteMode ? '' : String((existing ? existing.text : this.selectionText) || '').slice(0, 300);
    $('noteModalTitle').textContent = existing ? '编辑笔记与标注' : (this.freeNoteMode ? '新建自由笔记' : '添加笔记与标注');
    this._noteQuoteText = quoteText;
    $('noteQuote').textContent = quoteText;
    $('noteQuote').hidden = !quoteText;
    $('noteInput').value = existing?.note || '';
    $('noteDeleteBtn').hidden = !existing;
    this._noteTags = existing ? [...hlTagsOf(existing)] : [];
    this._noteStar = Boolean(existing?.starred);
    this._noteStyle = existing ? hlStyleOf(existing) : (this._markStyle || 'highlight');
    this._noteColor = existing ? hlColorOf(existing) : (this._markColor || 'yellow');
    $('noteStarCheck').checked = this._noteStar;
    $('noteTagInput').value = '';
    $('noteModal').hidden = false;
    $('selectionToolbar').hidden = true;
    this.closeHighlightPopover();
    this._syncNoteModalControls();
    this._renderNoteTagEditor();
    this._syncNoteCharCount();
    setTimeout(() => $('noteInput').focus(), 30);
  }
  closeNoteModal() {
    $('noteModal').hidden = true;
    if (this._pendingNoteSelection) {
      this.selectionText = '';
      this.selectionRange = null;
      this.selectionAnchor = null;
    }
    this._pendingNoteSelection = null;
    this.editingHighlightId = null;
    this.freeNoteMode = false;
    this._noteTags = [];
    this._noteStar = false;
    this._noteQuoteText = '';
    $('noteTagInput').value = '';
  }
  async saveNote() {
    if ($('noteTagInput').value.trim()) {
      this._addNoteTag($('noteTagInput').value);
      $('noteTagInput').value = '';
    }
    const note = $('noteInput').value.trim().slice(0, 2000);
    const existing = this.editingHighlightId ? (this.book.highlights || []).find(h => h.id === this.editingHighlightId) : null;
    const tags = [...this._noteTags];
    const pending = this._pendingNoteSelection;
    const sourceText = existing ? existing.text : (this.freeNoteMode ? '' : (pending?.text || this.selectionText || ''));
    const hasQuote = Boolean(sourceText);
    if (!note && !hasQuote) {
      this.ctx.toast(existing ? '笔记内容为空；如需删除请点「删除这条」' : '请先写下笔记内容', true);
      return;
    }
    const style = HL_STYLES.includes(this._noteStyle) ? this._noteStyle : 'highlight';
    const color = HL_COLORS.includes(this._noteColor) ? this._noteColor : 'yellow';
    const shared = { note, style, color, tags, starred: this._noteStar };
    // 摘录和自由笔记都保存落点；旧标注无 anchor 时仍优先按正文/原文定位。
    if (!existing || !existing.text) shared.anchor = this._captureHighlightAnchor();
    try {
      let item;
      if (existing) {
        item = await api.patch(`/api/books/${this.bookId}/highlights/${existing.id}`, shared);
        const idx = (this.book.highlights || []).findIndex(h => h.id === item.id);
        if (idx >= 0) this.book.highlights[idx] = item;
        this._rememberMarkStyle(style, color);
      } else {
        const text = sourceText;
        const sourceRange = pending?.range || this.selectionRange;
        const quote = text ? (pending?.anchor || this._pendingNoteSelection?.anchor || this.selectionAnchor || this._buildQuote(sourceRange, text)) : null;
        item = await api.post(`/api/books/${this.bookId}/highlights`, {
          chapterIndex: this.chapterIndex,
          spineIndex: this.spineIndex,
          text,
          quote,
          ...shared
        });
        this.book.highlights = this.book.highlights || [];
        this.book.highlights.push(item);
        this._rememberMarkStyle(style, color);
        window.getSelection()?.removeAllRanges();
      }
      const wasEditing = Boolean(existing);
      this.closeNoteModal();
      this.refreshHighlights();
      this.renderNotes();
      this.ctx.toast(wasEditing ? '笔记已更新' : '笔记已保存');
    } catch (err) {
      this.ctx.toast(`保存失败：${err.message}`, true);
    }
  }

  // ---------- 标注落点与重绘 ----------
  refreshHighlights() {
    if (this.type !== 'reflowable') return;
    this.applyHighlights();
    // 章节 DOM 重排后再兜底重绘一次，避免删除/改色后偶发的高亮丢失
    requestAnimationFrame(() => { this.applyHighlights(); this.scheduleStageRelayout(0); });
  }
  _normalizeWithMap(text) {
    let norm = '';
    const map = [];
    let prevSpace = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (/\s/.test(ch)) {
        if (!prevSpace) { norm += ' '; map.push(i); prevSpace = true; }
      } else {
        norm += ch; map.push(i); prevSpace = false;
      }
    }
    return { norm, map };
  }
  _resolveHighlightSpan(text, h) {
    const clean = (v) => String(v || '').replace(/\s+/g, ' ').trim();
    const q = h.quote;
    // 1) 优先使用保存时的原文偏移（正文未变时最精确，可区分重复出现的同一段话）
    if (q && Number.isFinite(q.start) && Number.isFinite(q.end) && q.start >= 0 && q.end > q.start && q.end <= text.length) {
      const raw = text.slice(q.start, q.end);
      const want = clean(h.text);
      if (want && clean(raw) === want) return { start: q.start, end: q.end };
    }
    // 2) 回退：按文本匹配（忽略空白差异），优先上下文吻合的出现位置，其次按 occurrence
    const want = clean(h.text);
    if (!want) return null;
    const { norm, map } = this._normalizeWithMap(text);
    const matches = [];
    let from = 0;
    while (matches.length < 300) {
      const idx = norm.indexOf(want, from);
      if (idx < 0) break;
      matches.push(idx);
      from = idx + Math.max(1, want.length);
    }
    if (!matches.length) return null;
    const prefix = clean(q?.prefix || '');
    const suffix = clean(q?.suffix || '');
    let pick = -1;
    if (prefix || suffix) {
      for (const idx of matches) {
        const before = clean(norm.slice(Math.max(0, idx - prefix.length - 4), idx));
        const after = clean(norm.slice(idx + want.length, idx + want.length + suffix.length + 4));
        const preOk = !prefix || before.endsWith(prefix);
        const sufOk = !suffix || after.startsWith(suffix);
        if (preOk && sufOk) { pick = idx; break; }
      }
    }
    if (pick < 0) {
      const occ = Number.isFinite(q?.occurrence) ? Math.max(0, q.occurrence) : 0;
      pick = matches[Math.min(occ, matches.length - 1)];
    }
    if (pick == null || pick < 0) return null;
    const start = map[pick];
    const lastNorm = pick + want.length - 1;
    const end = lastNorm < map.length ? map[lastNorm] + 1 : text.length;
    return { start, end: Math.min(text.length, end) };
  }
  _wrapTextRange(content, start, end, h) {
    const color = hlColorOf(h);
    const style = hlStyleOf(h);
    const tags = hlTagsOf(h);
    let pos = 0;
    const targets = [];
    const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const len = node.nodeValue.length;
      const nStart = pos;
      const nEnd = pos + len;
      pos = nEnd;
      if (!len || nEnd <= start || nStart >= end) continue;
      if (node.parentElement?.closest('style, script')) continue;
      const from = Math.max(0, start - nStart);
      const to = Math.min(len, end - nStart);
      // 跳过块与块之间的纯空白文本节点，避免空行被 mark 撑出多余一行
      if (!node.nodeValue.slice(from, to).trim()) continue;
      targets.push({ node, from, to });
    }
    if (!targets.length) return;
    for (const t of targets) {
      let n = t.node;
      if (t.from > 0) { try { n = n.splitText(t.from); } catch { continue; } }
      if (t.to > t.from && t.to - t.from < n.nodeValue.length) { try { n.splitText(t.to - t.from); } catch { /* 忽略 */ } }
      const mark = document.createElement('mark');
      mark.className = `hl-${color} mk-${style}${h.note ? ' has-note' : ''}`;
      mark.dataset.hid = h.id;
      mark.dataset.style = style;
      mark.title = h.note ? h.note.slice(0, 80) : `${HL_STYLE_LABELS[style]}${tags.length ? ` · #${tags.join(' #')}` : ''}`;
      n.parentNode.insertBefore(mark, n);
      mark.appendChild(n);
    }
  }
  applyHighlights() {
    const content = $('chapterContent');
    if (!content) return;
    content.querySelectorAll('.inline-note[data-note-for]').forEach(n => n.remove());
    content.querySelectorAll('mark[data-hid]').forEach(m => m.replaceWith(...m.childNodes));
    // 合并被 mark 切碎后留下的相邻文本节点，保证字符偏移口径稳定
    try { content.normalize(); } catch { /* 忽略 */ }
    const items = (this.book.highlights || []).filter(h => h && h.text && h.spineIndex === this.spineIndex);
    if (!items.length) return;
    const { text } = this._contentTextNodes(content);
    for (const h of items) {
      const span = this._resolveHighlightSpan(text, h);
      if (!span) continue;
      this._wrapTextRange(content, span.start, span.end, h);
    }
    for (const h of items) {
      if (!h.note) continue;
      const marks = [...content.querySelectorAll(`mark[data-hid="${cssEsc(h.id)}"]`)];
      marks[marks.length - 1]?.classList.add('note-mark-end');
    }
    this._renderInlineNotes(content);
  }
  _renderInlineNotes(content) {
    // 正文只保留标注本身；笔记不再作为卡片插入段落之间，避免打乱分页和阅读位置。
    // 查看与编辑仍通过点击已标注文字弹出的阅读卡片和「笔记栏」完成。
    content.querySelectorAll('.inline-note[data-note-for]').forEach(n => n.remove());
  }
  _guardImages(scope) {
    scope.querySelectorAll('img').forEach(img => {
      img.onerror = () => {
        if (img.classList.contains('img-error')) return;
        img.classList.add('img-error');
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'btn btn-ghost img-retry';
        retry.textContent = '图片加载失败 · 点按重试';
        retry.onclick = (e) => {
          e.preventDefault(); e.stopPropagation();
          const original = img.src;
          retry.replaceWith(img);
          img.classList.remove('img-error');
          img.src = original + (original.includes('?') ? '&' : '?') + 'retry=' + Date.now();
        };
        img.replaceWith(retry);
      };
    });
  }

  async addBookmark() {
    let excerpt = '';
    const reflow = this.type === 'reflowable';
    if (reflow) {
      const sel = window.getSelection()?.toString().trim();
      if (sel) excerpt = sel;
      else {
        const p = $('chapterContent').querySelector('p');
        excerpt = (p?.textContent || '').trim().slice(0, 80);
      }
    }
    const item = await api.post(`/api/books/${this.bookId}/bookmarks`, {
      chapterIndex: this.chapterIndex,
      spineIndex: this.spineIndex,
      title: reflow ? (this.book.chapters[this.chapterIndex]?.title || '书签') : this.pageLabel(),
      excerpt,
      scrollRatio: reflow ? this.scrollRatio : 0,
      page: this.page
    });
    this.book.bookmarks = this.book.bookmarks || [];
    this.book.bookmarks.push(item);
    this.renderBookmarks();
    const quick = document.querySelector('#inkMBar [data-bar="bookmark"]');
    if (quick) {
      quick.classList.add('active');
      clearTimeout(this._bookmarkPulseTimer);
      this._bookmarkPulseTimer = setTimeout(() => quick.classList.remove('active'), 900);
    }
    this.ctx.toast('书签已添加');
  }

  // ---------- PDF / 漫画 页码与双页 ----------
  getTotalPages() {
    return this.type === 'pdf' ? (this.pdfDoc?.numPages || this.book.pageCount || 1) : (this.book.pageCount || 1);
  }
  normalizePage(page) {
    const total = this.getTotalPages();
    let p = clamp(Math.round(page), 1, total);
    if (!this.settings.coverSingle || p === 1 || !this.isSpread()) return p;
    const minStart = 2;
    if (p >= minStart && p < total) p = clamp(p - ((p - minStart) % 2), minStart, total);
    return p;
  }
  pageStep(delta) {
    const total = this.getTotalPages();
    const spread = this.isSpread();
    if (!spread) return this.page + delta;
    if (this.settings.coverSingle && this.page === 1) return delta > 0 ? 2 : 1;
    const start = this.settings.coverSingle ? 2 : 1;
    let p = this.page + (delta > 0 ? 2 : -2);
    if (p < start) p = 1;
    return clamp(p, 1, total);
  }
  pageLabel() {
    const total = this.getTotalPages();
    if (this.isSpread() && !(this.settings.coverSingle && this.page === 1) && this.page + 1 <= total) {
      return `第 ${this.page}–${this.page + 1} 页`;
    }
    return `第 ${this.page} 页`;
  }
  async initPdf() {
    $('pdfPageTotal').textContent = `/ ${this.book.pageCount}`;
    this.pdfDoc = await openPdf(`/api/books/${this.bookId}/file`);
    await this.goToPage(this.page);
  }
  async goToPage(page) {
    if (this.type === 'pdf') {
      this.page = this.normalizePage(page);
      $('pdfPageInput').value = this.page;
      $('readerChapterTitle').textContent = this.pageLabel();
      if (this._pdfFlow() === 'continuous' && this._pdfContActive) {
        const hit = $('pdfContinuous').querySelector(`[data-page="${this.page}"]`);
        if (hit) $('pdfScroll').scrollTop = Math.max(0, hit.offsetTop - 8);
        this._syncPdfPageIndicator();
      } else {
        await this.renderPdfPageNow();
        $('pdfScroll').scrollTop = 0;
      }
      this._updateGlobalProgressUI();
      this.scheduleSave();
    } else if (this.type === 'comic') {
      this.page = this.normalizePage(page);
      if (this._comicFlow() === 'continuous' && this._comicContActive) {
        const hit = $('comicContinuous')?.querySelector(`[data-page="${this.page}"]`);
        if (hit) $('comicStage').scrollTop = Math.max(0, hit.offsetTop - 8);
        const total = this.book.pageCount || 1;
        $('comicIndicator').textContent = `${this.pageLabel()} / ${total}`;
        $('readerChapterTitle').textContent = this.pageLabel();
      } else {
        this.renderComicPages();
      }
      this._updateGlobalProgressUI();
      this.scheduleSave();
    }
  }
  _syncComicContinuousPage() {
    if (!this._comicContActive || !this.book?.pages?.length) return;
    const stage = $('comicStage'), box = $('comicContinuous');
    if (!stage || !box) return;
    const mark = stage.getBoundingClientRect().top + Math.min(90, stage.clientHeight * 0.25);
    let found = 1;
    for (const el of box.children) {
      if (el.getBoundingClientRect().top <= mark) found = Number(el.dataset.page) || found;
      else break;
    }
    if (found !== this.page) {
      this.page = found;
      const total = this.book.pageCount || 1;
      $('comicIndicator').textContent = `${this.pageLabel()} / ${total}`;
      $('readerChapterTitle').textContent = this.pageLabel();
      this._updateGlobalProgressUI();
      this.scheduleSave();
    }
  }
  renderComicContinuous() {
    const stage = $('comicStage'), box = $('comicContinuous'), pair = $('comicPages');
    if (!stage || !box) return;
    const total = this.book.pageCount || 1;
    pair.hidden = true;
    box.hidden = false;
    stage.classList.add('continuous');
    stage.classList.remove('zoomed');
    if (!this._comicContActive || box.childElementCount !== total) {
      box.innerHTML = '';
      for (let i = 1; i <= total; i++) {
        const wrap = document.createElement('div');
        wrap.className = 'comic-cont-page';
        wrap.dataset.page = String(i);
        const img = document.createElement('img');
        img.loading = 'lazy';
        img.decoding = 'async';
        img.alt = `第 ${i} 页`;
        img.src = this.book.pages[i - 1]?.url || '';
        wrap.appendChild(img);
        box.appendChild(wrap);
      }
      this._comicContActive = true;
    }
    if (!this._comicContScroll) {
      this._comicContScroll = () => this._syncComicContinuousPage();
      stage.addEventListener('scroll', this._comicContScroll, { passive: true });
    }
    $('comicIndicator').textContent = `${this.pageLabel()} / ${total}`;
    $('readerChapterTitle').textContent = this.pageLabel();
    requestAnimationFrame(() => {
      const hit = box.querySelector(`[data-page="${this.page}"]`);
      if (hit && Math.abs(stage.scrollTop) < 4 && this.page > 1) stage.scrollTop = Math.max(0, hit.offsetTop - 8);
      this._syncComicContinuousPage();
    });
  }
  renderComicPages() {
    if (this._comicFlow() === 'continuous') {
      this.renderComicContinuous();
      return;
    }
    const cont = $('comicContinuous');
    if (cont) cont.hidden = true;
    $('comicPages').hidden = false;
    $('comicStage').classList.remove('continuous');
    this._comicContActive = false;
    const total = this.book.pageCount || 1;
    const spread = this.isSpread();
    const showSecond = spread && !(this.settings.coverSingle && this.page === 1) && this.page + 1 <= total;
    const c1 = $('comicImage');
    const c2 = $('comicImage2');
    c1.src = this.book.pages[this.page - 1]?.url || '';
    c2.hidden = !showSecond;
    if (showSecond) c2.src = this.book.pages[this.page]?.url || '';
    $('comicPages').classList.toggle('spread', showSecond);
    $('comicStage').classList.toggle('rtl', this.settings.comicDirection === 'rtl');
    $('comicStage').classList.remove('zoomed');
    $('comicStage').style.overflow = '';
    $('comicPages').style.transform = '';
    $('comicPages').style.transformOrigin = '';
    this._comicZoom = 1;
    $('comicIndicator').textContent = `${this.pageLabel()} / ${total}`;
    $('readerChapterTitle').textContent = this.pageLabel();
    $('comicStage').scrollTop = 0;
    // 预加载相邻数页，翻页时即时显示
    this._comicPreload = this._comicPreload || [];
    const end = Math.min(total, this.page + (spread ? 5 : 4));
    for (let p = this.page - 1; p <= end; p++) {
      if (p === this.page || (showSecond && p === this.page + 1) || p < 1 || p > total) continue;
      const im = new Image();
      im.src = this.book.pages[p - 1]?.url || '';
      this._comicPreload.push(im);
    }
    if (this._comicPreload.length > 14) this._comicPreload = this._comicPreload.slice(-14);
  }
  _syncPdfPageIndicator() {
    $('pdfPageInput').value = this.page;
    $('readerChapterTitle').textContent = this.pageLabel();
  }
  _syncPdfContinuousPage() {
    if (!this._pdfContActive || !this.pdfDoc) return;
    const scroll = $('pdfScroll'), box = $('pdfContinuous');
    const mark = scroll.getBoundingClientRect().top + Math.min(90, scroll.clientHeight * 0.25);
    let found = 1;
    for (const el of box.children) {
      if (el.getBoundingClientRect().top <= mark) found = Number(el.dataset.page) || found;
      else break;
    }
    if (found !== this.page) {
      this.page = found;
      this._syncPdfPageIndicator();
      this.scheduleSave();
    }
  }
  async renderPdfContinuous() {
    if (!this.pdfDoc) return;
    if (this.pdfRendering) { await new Promise(r => setTimeout(r, 80)); return this.renderPdfContinuous(); }
    this.pdfRendering = true;
    try {
      if (this._pdfContObserver) { this._pdfContObserver.disconnect(); this._pdfContObserver = null; }
      const scroll = $('pdfScroll'), box = $('pdfContinuous'), total = this.pdfDoc.numPages;
      $('pdfPages').hidden = true; box.hidden = false; box.innerHTML = '';
      this._pdfContActive = true;
      const availW = Math.max(220, Math.min(1100, scroll.clientWidth - 20));
      const first = await this.pdfDoc.getPage(1);
      const vp = first.getViewport({ scale: 1, rotation: this.rotation });
      const zoom = this._pdfFit ? clamp(availW / vp.width, 0.4, 3) : this.zoom;
      this.zoom = zoom;
      $('pdfZoomVal').textContent = `${Math.round(zoom * 100)}%`;
      const estW = Math.round(vp.width * zoom), estH = Math.round(vp.height * zoom);
      const isNearScroll = (el, pad = 1100) => {
        const sr = scroll.getBoundingClientRect();
        const r = el.getBoundingClientRect();
        return r.bottom >= sr.top - pad && r.top <= sr.bottom + pad;
      };
      const evictFarCanvases = () => {
        const loaded = box.querySelectorAll('.pdf-cont-page[data-loaded="1"]');
        if (loaded.length <= 10) return;
        const pad = Math.max(2400, scroll.clientHeight * 4);
        for (const el of loaded) {
          if (!isNearScroll(el, pad)) {
            el.dataset.loaded = '';
            el.replaceChildren();
          }
        }
      };
      const renderOne = async (wrapper) => {
        if (wrapper.dataset.loaded === '1' || !wrapper.isConnected) return;
        if (!isNearScroll(wrapper, 1100)) return;
        wrapper.dataset.loaded = '1';
        try {
          const canvas = document.createElement('canvas');
          await renderPdfPage(this.pdfDoc, Number(wrapper.dataset.page), canvas, zoom, this.rotation, this._pdfTrim(), this._pdfCrop());
          if ((this._pdfTrim() || this._hasPdfManualCrop()) && this._pdfFit) this._fitPdfCanvasToViewport(canvas, { maxWidth: availW });
          wrapper.replaceChildren(canvas); wrapper.style.width = canvas.style.width; wrapper.style.height = canvas.style.height; wrapper.style.minHeight = '0';
          evictFarCanvases();
        } catch (err) {
          wrapper.dataset.loaded = ''; wrapper.textContent = '本页渲染失败，滚动后重试';
          wrapper.onclick = (e) => { e.stopPropagation(); wrapper.onclick = null; wrapper.dataset.loaded = ''; renderOne(wrapper); };
        }
      };
      for (let i = 1; i <= total; i++) {
        const el = document.createElement('div'); el.className = 'pdf-cont-page'; el.dataset.page = String(i);
        el.style.width = `${estW}px`; el.style.height = `${estH}px`;
        box.appendChild(el);
      }
      if (!this._pdfContScroll) { this._pdfContScroll = () => this._syncPdfContinuousPage(); scroll.addEventListener('scroll', this._pdfContScroll, { passive: true }); }
      if (window.IntersectionObserver) {
        this._pdfContObserver = new IntersectionObserver(entries => {
          for (const entry of entries) if (entry.isIntersecting) {
            this._pdfContQueue = (this._pdfContQueue || Promise.resolve()).then(() => renderOne(entry.target)).catch(() => {});
          }
        }, { root: scroll, rootMargin: '700px 0px' });
        box.querySelectorAll('.pdf-cont-page').forEach(el => this._pdfContObserver.observe(el));
      } else {
        for (const el of box.children) await renderOne(el);
      }
      this._syncPdfPageIndicator();
      requestAnimationFrame(() => {
        const hit = box.querySelector(`[data-page="${this.page}"]`);
        if (hit && this.page > 1) scroll.scrollTop = Math.max(0, hit.offsetTop - 8);
        this._syncPdfContinuousPage();
      });
    } catch (err) { this.ctx.toast(`PDF 连续模式失败：${err.message}`, true); }
    finally { this.pdfRendering = false; }
  }
  _pdfCacheKey(pageNo, zoom) {
    const c = this._pdfCrop();
    const ck = c ? `${c.left || 0},${c.top || 0},${c.right || 0},${c.bottom || 0}` : '';
    return `${pageNo}|${Number(zoom || this.zoom).toFixed(4)}|${this.rotation}|${this._pdfTrim() ? 1 : 0}|${ck}`;
  }
  _getCachedPdfBitmap(pageNo, zoom) {
    if (!this._pdfBitmapCache) return null;
    return this._pdfBitmapCache.get(this._pdfCacheKey(pageNo, zoom || this.zoom)) || null;
  }
  _schedulePdfAdjacentPreRender(zoom, showSecond) {
    clearTimeout(this._pdfPreRenderTimer);
    if (!this.pdfDoc || this._pdfFlow() === 'continuous' || showSecond) return;
    const total = this.pdfDoc.numPages;
    const candidates = [this.page + 1, this.page - 1].filter(p => p >= 1 && p <= total);
    if (!candidates.length) return;
    this._pdfPreRenderTimer = setTimeout(async () => {
      if (!this.pdfDoc || this._pdfFlow() === 'continuous') return;
      this._pdfBitmapCache = this._pdfBitmapCache || new Map();
      for (const p of candidates) {
        if (this._turning || this._drag || this.pdfRendering || !this.pdfDoc) return;
        const key = this._pdfCacheKey(p, zoom);
        if (this._pdfBitmapCache.has(key)) continue;
        try {
          let pZoom = zoom;
          if (this._pdfFit) {
            const fitW = await fitWidthScale(this.pdfDoc, p, $('pdfScroll').clientWidth - 20, this.rotation);
            pZoom = Math.min(zoom, fitW);
          }
          const off = document.createElement('canvas');
          await renderPdfPage(this.pdfDoc, p, off, pZoom, this.rotation, this._pdfTrim(), this._pdfCrop());
          if (!this.pdfDoc) return;
          this._pdfBitmapCache.set(this._pdfCacheKey(p, pZoom), off);
          if (pZoom !== zoom) this._pdfBitmapCache.set(key, off);
          while (this._pdfBitmapCache.size > 3) {
            const oldest = this._pdfBitmapCache.keys().next().value;
            this._pdfBitmapCache.delete(oldest);
          }
        } catch { /* 预渲染失败不影响主流程 */ }
      }
    }, 90);
  }
  async renderPdfPageNow() {
    if (!this.pdfDoc) return;
    if (this.pdfRendering) { await new Promise(r => setTimeout(r, 80)); return this.renderPdfPageNow(); }
    if (this._pdfFlow() === 'continuous') return this.renderPdfContinuous();
    $('pdfContinuous').hidden = true;
    $('pdfPages').hidden = false;
    if (this._pdfContObserver) { this._pdfContObserver.disconnect(); this._pdfContObserver = null; }
    this._pdfContActive = false;
    this.pdfRendering = true;
    try {
      const total = this.pdfDoc.numPages;
      const spread = this.isSpread();
      const showSecond = spread && !(this.settings.coverSingle && this.page === 1) && this.page + 1 <= total;
      const c1 = $('pdfCanvas');
      const c2 = $('pdfCanvas2');
      c2.hidden = !showSecond;
      $('pdfPages').classList.toggle('spread', showSecond);
      let zoom = this.zoom;
      // 只在“自动适配”状态下按窗口收敛；手动缩放后按用户的值渲染，允许放大后滚动查看
      if (this._pdfFit) {
        if (showSecond) {
          const maxFitW = await fitWidthScale(this.pdfDoc, this.page, ($('pdfScroll').clientWidth - 40) / 2, this.rotation);
          zoom = Math.min(zoom, maxFitW);
        }
        if (spread) {
          const availH = Math.max(240, $('pdfScroll').clientHeight - 60);
          const vp1 = (await this.pdfDoc.getPage(this.page)).getViewport({ scale: 1, rotation: this.rotation });
          const maxFitH = availH / vp1.height;
          zoom = Math.min(zoom, maxFitH);
        }
        // 单页模式（含手机竖屏）：按可视宽度收敛，避免默认 120% 在窄屏上被裁切
        if (!showSecond && !spread) {
          const fitW = await fitWidthScale(this.pdfDoc, this.page, $('pdfScroll').clientWidth - 20, this.rotation);
          zoom = Math.min(zoom, fitW);
        }
      }
      this.zoom = zoom;
      $('pdfZoomVal').textContent = `${Math.round(zoom * 100)}%`;
      if (showSecond) {
        await Promise.all([
          renderPdfPage(this.pdfDoc, this.page, c1, zoom, this.rotation, this._pdfTrim(), this._pdfCrop()),
          renderPdfPage(this.pdfDoc, this.page + 1, c2, zoom, this.rotation, this._pdfTrim(), this._pdfCrop())
        ]);
      } else {
        const cached = this._getCachedPdfBitmap(this.page, zoom);
        if (cached && cached.width && cached.height) {
          const dpr = window.devicePixelRatio || 1;
          c1.width = cached.width;
          c1.height = cached.height;
          c1.style.width = `${Math.round(cached.width / dpr)}px`;
          c1.style.height = `${Math.round(cached.height / dpr)}px`;
          c1.getContext('2d').drawImage(cached, 0, 0);
        } else {
          await renderPdfPage(this.pdfDoc, this.page, c1, zoom, this.rotation, this._pdfTrim(), this._pdfCrop());
        }
      }
      const immersive = document.body.classList.contains('immersive');
      if ((this._pdfTrim() || this._hasPdfManualCrop() || immersive) && this._pdfFit) {
        const maxWidth = Math.max(120, ($('pdfScroll').clientWidth - (showSecond ? 28 : 20)) / (showSecond ? 2 : 1));
        const maxHeight = Math.max(200, $('pdfScroll').clientHeight - 12);
        const cover = immersive && !showSecond && window.innerWidth < window.innerHeight;
        for (const cv of showSecond ? [c1, c2] : [c1]) this._fitPdfCanvasToViewport(cv, { maxWidth, maxHeight, cover });
        if (cover) requestAnimationFrame(() => {
          const sc = $('pdfScroll');
          if (sc.scrollWidth > sc.clientWidth) sc.scrollLeft = (sc.scrollWidth - sc.clientWidth) / 2;
        });
      }
      $('pdfPageInput').value = this.page;
      // 空闲预渲染相邻页面位图，下次翻页毫秒级秒切
      this._schedulePdfAdjacentPreRender(zoom, showSecond);
    } catch (err) { this.ctx.toast(`PDF 渲染失败：${err.message}`, true); }
    finally { this.pdfRendering = false; }
  }
  _hasPdfManualCrop() {
    const c = this._pdfCrop();
    return !!(c && (Number(c.left) || Number(c.top) || Number(c.right) || Number(c.bottom)));
  }
  async openPdfManualCrop() {
    if (this.type !== 'pdf' || !this.pdfDoc) return;
    try {
      const preview = document.createElement('canvas');
      await renderPdfPage(this.pdfDoc, this.page, preview, this.zoom, this.rotation, this._pdfTrim(), null);
      $('pdfCropImage').src = preview.toDataURL('image/jpeg', 0.9);
      const c = this._pdfCrop() || {};
      for (const [id, key] of [['pdfCropLeft', 'left'], ['pdfCropTop', 'top'], ['pdfCropRight', 'right'], ['pdfCropBottom', 'bottom']]) {
        $(id).value = String(Math.max(0, Math.min(45, Number(c[key]) || 0)));
      }
      this._updatePdfCropOverlay();
      $('pdfCropModal').hidden = false;
    } catch (err) { this.ctx.toast?.(`无法打开裁剪预览：${err.message}`, true); }
  }
  _updatePdfCropOverlay() {
    const get = id => Math.max(0, Math.min(45, Number($(id).value) || 0));
    const left = get('pdfCropLeft'), top = get('pdfCropTop'), right = get('pdfCropRight'), bottom = get('pdfCropBottom');
    $('pdfCropLeftVal').textContent = `${left}%`;
    $('pdfCropTopVal').textContent = `${top}%`;
    $('pdfCropRightVal').textContent = `${right}%`;
    $('pdfCropBottomVal').textContent = `${bottom}%`;
    const sel = $('pdfCropSelection');
    sel.style.left = `${left}%`; sel.style.top = `${top}%`;
    sel.style.width = `${100 - left - right}%`; sel.style.height = `${100 - top - bottom}%`;
  }
  _applyPdfCrop() {
    const val = id => Math.max(0, Math.min(45, Number($(id).value) || 0));
    const crop = { left: val('pdfCropLeft'), top: val('pdfCropTop'), right: val('pdfCropRight'), bottom: val('pdfCropBottom') };
    $('pdfCropModal').hidden = true;
    this._savePdfPrefs({ crop });
    this.ctx.saveSettings?.({ pdfManualCrop: crop });
    this.ctx.toast?.('手动裁剪已应用');
  }
  _fitPdfCanvasToViewport(canvas, { maxWidth, maxHeight = 0, cover = false }) {
    const w = parseFloat(canvas.style.width), h = parseFloat(canvas.style.height);
    if (!(w > 0) || !(h > 0)) return;
    let scale = maxWidth / w;
    if (maxHeight > 0) scale = cover ? Math.max(scale, maxHeight / h) : Math.min(scale, maxHeight / h);
    if (!(scale > 0) || !Number.isFinite(scale) || Math.abs(scale - 1) < 0.01) return;
    canvas.style.width = `${Math.floor(w * scale)}px`;
    canvas.style.height = `${Math.floor(h * scale)}px`;
  }
  // ---------- 沉浸 / 自动滚屏 ----------
  toggleImmersive() {
    const on = document.body.classList.toggle('immersive');
    $('fullscreenBtn').classList.toggle('active', on);
    $('immersiveExitZone').hidden = !on;
    setTimeout(() => this.applySettings(), 30);
    if (this.type === 'reflowable' && this._isImageOnlyChapter()) {
      clearTimeout(this._imageImmersiveTimer);
      this._imageImmersiveTimer = setTimeout(() => {
        if (on) {
          this._fitImmersiveImageCover();
        } else {
          this._imageImmersiveMinScale = 1;
          this._imageZoom = { scale: 1, tx: 0, ty: 0 };
        }
        this._applyImageZoom();
      }, 120);
    }
    const touch = window.matchMedia?.('(pointer: coarse)').matches;
    this.ctx.toast(on ? (touch ? '沉浸阅读：轻点屏幕顶部退出' : '沉浸模式：点击顶部或按 F / Esc 退出') : '已退出沉浸模式');
  }
  toggleAutoScroll() {
    if (this.autoScroll) { this.stopAutoScroll(); return; }
    if (this.settings.viewMode !== 'scroll') {
      this.ctx.toast('自动滚屏仅适用于上下滚动模式');
      return;
    }
    this.autoScroll = true;
    this.autoScrollLast = performance.now();
    this.autoScrollAcc = 0;
    $('autoScrollBtn').classList.add('active');
    const tick = (now) => {
      if (!this.autoScroll) return;
      const dt = Math.min(0.1, Math.max(0, (now - this.autoScrollLast) / 1000));
      this.autoScrollLast = now;
      const vp = $('chapterViewport');
      // scrollTop 对小数取整会丢步进：先按浮点累积，攒够整像素再滚，否则低速时纹丝不动
      this.autoScrollAcc += (this.settings.autoScrollSpeed || 28) * dt;
      const px = Math.floor(this.autoScrollAcc);
      if (px > 0) {
        this.autoScrollAcc -= px;
        vp.scrollTop += px;
      }
      if (vp.scrollTop >= vp.scrollHeight - vp.clientHeight - 1) {
        this.autoScrollAcc = 0;
        this.stopAutoScroll();
        return;
      }
      this.autoScrollRaf = requestAnimationFrame(tick);
    };
    this.autoScrollRaf = requestAnimationFrame(tick);
    this.ctx.toast('自动滚屏已开启，滚动鼠标或按 Space 停止');
  }
  stopAutoScroll() {
    this.autoScroll = false;
    if (this.autoScrollRaf) cancelAnimationFrame(this.autoScrollRaf);
    this.autoScrollRaf = null;
    $('autoScrollBtn')?.classList.remove('active');
  }

  // ---------- 朗读 ----------
  toggleTts(silent = false) {
    if (!('speechSynthesis' in window)) { this.ctx.toast('当前浏览器不支持朗读', true); return; }
    if (this.ttsActive) {
      if (speechSynthesis.paused) { speechSynthesis.resume(); this.ctx.toast('继续朗读'); }
      else {
        speechSynthesis.pause();
        this.ctx.toast('已暂停朗读', false, { label: '停止', onClick: () => this.stopTts() });
      }
      return;
    }
    const text = (this.selectionText || $('chapterContent').innerText).trim();
    if (!text) { this.ctx.toast('当前章节无可读内容', true); return; }
    const utter = new SpeechSynthesisUtterance(text.slice(0, 15000));
    utter.lang = 'zh-CN';
    utter.rate = this.settings.ttsRate || 1;
    const voice = speechSynthesis.getVoices().find(v => /zh|Chinese/i.test(v.lang));
    if (voice) utter.voice = voice;
    const fullChapter = !this.selectionText;
    utter.onend = () => {
      if (!this.ttsActive) return;
      this.ttsActive = false;
      this._ttsFullChapter = false;
      $('ttsBtn').classList.remove('active');
      const next = this.chapterIndex + 1;
      if (fullChapter && this.type === 'reflowable' && next < this.book.chapters.length) {
        const bookId = this.bookId;
        this.loadChapter(next, { scrollRatio: 0 }).then(() => {
          if (this.bookId === bookId && !this.ttsActive && this.type === 'reflowable') this.toggleTts(true);
        }).catch(() => { /* 章节重试界面会给出反馈 */ });
      }
    };
    utter.onerror = () => { this.ttsActive = false; this._ttsFullChapter = false; $('ttsBtn').classList.remove('active'); };
    this._ttsFullChapter = fullChapter;
    this.ttsActive = true;
    $('ttsBtn').classList.add('active');
    speechSynthesis.speak(utter);
    if (!silent) this.ctx.toast(this.selectionText ? '从选中位置开始朗读' : '开始朗读，再次点击暂停');
  }
  stopTts() {
    const active = this.ttsActive;
    this.ttsActive = false;
    this._ttsFullChapter = false;
    if (active && 'speechSynthesis' in window) speechSynthesis.cancel();
    $('ttsBtn')?.classList.remove('active');
  }

  // ---------- 进度 ----------
  scheduleSave() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.flushProgress(), 500);
  }
  async flushProgress() {
    if (!this.book) return;
    const info = this.type === 'reflowable' ? this._globalPageInfo() : null;
    const progress = info
      ? (info.total > 1 ? info.index / (info.total - 1) : 0)
      : (this.type === 'reflowable'
        ? (this.chapterIndex + this.scrollRatio) / Math.max(1, this.book.chapters.length)
        : (this.page - 1) / Math.max(1, this.book.pageCount - 1));
    const position = {
      chapterIndex: this.chapterIndex,
      spineIndex: this.spineIndex,
      scrollRatio: this.scrollRatio,
      page: this.page,
      zoom: this.zoom
    };
    this.book.progress = clamp(progress, 0, 1);
    this.book.position = position;
    if (info) this._updateGlobalProgressUI();
    else {
      $('progressFill').style.width = `${(this.book.progress * 100).toFixed(1)}%`;
      $('statusRight').textContent = `${Math.round(this.book.progress * 100)}%`;
    }
    if (this.type === 'reflowable') {
      $('statusLeft').textContent = `${this.book.chapters[this.chapterIndex]?.title || ''} · ${this.chapterIndex + 1}/${this.book.chapters.length}`;
    } else {
      $('statusLeft').textContent = `${this.pageLabel()} / 共 ${this.book.pageCount} 页`;
    }
    const elapsedSec = this.readingSeconds + Math.round((Date.now() - this.sessionStart) / 1000);
    let remainMin;
    if (elapsedSec >= 20 && this.book.progress > 0.01) {
      remainMin = Math.round((elapsedSec / 60) * (1 - this.book.progress) / this.book.progress);
    } else if (this.type === 'reflowable') {
      remainMin = Math.round((this.book.chapters.length - this.chapterIndex - 1 + (1 - this.scrollRatio)) * 2.5);
    } else {
      remainMin = Math.round((this.book.pageCount - this.page) * 0.6);
    }
    $('statusTime').textContent = `已读 ${Math.max(1, Math.round(elapsedSec / 60))} 分钟 · 约剩 ${Math.max(0, remainMin)} 分钟`;
    // 阅读时长统计：按距上次提交的实际间隔累计，单次最多计 120 秒，避免挂机刷时长
    const now = Date.now();
    const dt = document.hidden ? 0 : Math.min(120, Math.max(0, (now - (this._lastFlushAt || now)) / 1000));
    this._lastFlushAt = now;
    this._pendingSeconds = (this._pendingSeconds || 0) + dt;
    const seconds = Math.floor(this._pendingSeconds);
    if (seconds > 0) this._pendingSeconds -= seconds;
    try { await api.post(`/api/books/${this.bookId}/progress`, { progress, position, seconds }); }
    catch { /* 忽略保存失败 */ }
  }
}

const DICT_SPK = '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11,5 6,9 2,9 2,15 6,15 11,19"/><path d="M15.5 8.5a5 5 0 010 7"/></svg>';
const DICT_STYLE_LABELS = { 文: '文言', 古: '古义', 书: '书面', 口: '口语', 方: '方言', 俗: '俗语', 敬: '敬辞', 谦: '谦辞', 贬: '贬义', 褒: '褒义', 雅: '雅称', 旧: '旧称', 俚: '俚语', 拟: '拟声', 象: '象声', 音: '音译', 外: '外来语', 缩: '缩略' };
function escapeHtml(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
// cubic-bezier 求解，用于翻页的逐帧弯曲动画
function cubicBezierEase(x1, y1, x2, y2) {
  const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
  const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
  const sx = t => ((ax * t + bx) * t + cx) * t;
  const sy = t => ((ay * t + by) * t + cy) * t;
  const dx = t => (3 * ax * t + 2 * bx) * t + cx;
  return (x) => {
    let t = Math.min(1, Math.max(0, x));
    for (let i = 0; i < 6; i++) {
      const err = sx(t) - x;
      if (Math.abs(err) < 1e-4) break;
      const d = dx(t);
      if (Math.abs(d) < 1e-5) break;
      t = Math.min(1, Math.max(0, t - err / d));
    }
    return sy(t);
  };
}
const FLIP_EASE = cubicBezierEase(.4, .03, .5, .97);
const CURL_TAP_EASE = cubicBezierEase(.25, .86, .32, 1);
const CURL_OUT_EASE = cubicBezierEase(.2, .9, .3, 1);
function escapeAttr(s) {
  return escapeHtml(s).replace(/'/g, '&#39;');
}
function decodeSafe(s) {
  try { return decodeURIComponent(String(s || '')); } catch { return String(s || ''); }
}
function comboFromEvent(e) {
  let key = e.key === ' ' ? 'space' : String(e.key || '').toLowerCase();
  if (key === '=') key = '+';
  if (key === '_') key = '-';
  if (key === 'esc') key = 'escape';
  const mods = [];
  if (e.ctrlKey || e.metaKey) mods.push('ctrl');
  if (e.altKey) mods.push('alt');
  if (e.shiftKey && key.length > 1) mods.push('shift');
  if (!key) return '';
  return [...mods, key].join('+');
}
function formatCombo(combo) {
  if (!combo) return '';
  const keyNames = {
    arrowleft: '←', arrowright: '→', arrowup: '↑', arrowdown: '↓',
    space: 'Space', escape: 'Esc', enter: 'Enter', '+': '+', '-': '-'
  };
  let rest = String(combo);
  const mods = [];
  while (true) {
    const m = rest.match(/^(ctrl|alt|shift)\+(.+)$/);
    if (!m) break;
    mods.push(m[1]);
    rest = m[2];
  }
  const modLabel = { ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift' };
  const keyLabel = keyNames[rest] || (rest.length === 1 ? rest.toUpperCase() : rest);
  return [...mods.map(m => modLabel[m]), keyLabel].join(' + ');
}
function printHtmlDocument(html) {
  if (typeof window.__inkNativePrint === 'function') {
    window.__inkNativePrint(html, '墨阅笔记');
    return;
  }
  const old = document.getElementById('printFrame');
  if (old) old.remove();
  const frame = document.createElement('iframe');
  frame.id = 'printFrame';
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden;';
  document.body.appendChild(frame);
  const doc = frame.contentDocument;
  doc.open();
  doc.write(html);
  doc.close();
  const go = () => {
    try {
      frame.contentWindow.focus();
      frame.contentWindow.print();
    } catch { /* 忽略打印被阻止 */ }
    setTimeout(() => frame.remove(), 60000);
  };
  setTimeout(go, 120);
}
