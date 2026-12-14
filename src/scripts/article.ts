/**
 * Article reader behaviour: reading progress (article content only), scroll spy,
 * the mobile table of contents (inline + floating sheet), the "back to list" link,
 * and code/table/image helpers (copy, line wrap, long-code collapse, scroll hint, zoom).
 */
import { copyText, showToast } from './copy';
import { ARCHIVE_RESTORE_KEY, ARCHIVE_RETURN_KEY } from './archive-return';

const RING_C = 201.06;

export function initArticle() {
  const content = document.querySelector<HTMLElement>('[data-article-content]');
  const header = document.getElementById('site-header');
  if (!content) return;

  // Keep --header-h equal to the real sticky header height (scroll offsets, sticky TOC).
  const syncHeader = () => {
    if (header) document.documentElement.style.setProperty('--header-h', `${header.offsetHeight}px`);
  };
  syncHeader();
  if (header && 'ResizeObserver' in window) new ResizeObserver(syncHeader).observe(header);

  const bar = document.querySelector<HTMLElement>('[data-progress-bar]');
  const barWrap = bar?.parentElement;
  const ring = document.querySelector<SVGCircleElement>('[data-progress-ring]');
  const ringText = document.querySelector<SVGTextElement>('[data-progress-text]');
  const pctLabels = Array.from(document.querySelectorAll<HTMLElement>('[data-progress-label]'));
  const headings = Array.from(content.querySelectorAll<HTMLElement>('h1[id], h2[id], h3[id]'));
  const links = Array.from(document.querySelectorAll<HTMLAnchorElement>('[data-toc-link]'));
  let lastPct = -1;
  let lastActive: string | null = null;
  let pending = false;

  function compute() {
    pending = false;
    const headerH = header?.offsetHeight ?? 0;
    const rect = content!.getBoundingClientRect();
    const viewH = window.innerHeight - headerH;
    const scrollable = rect.height - viewH;
    let pct: number;
    if (scrollable <= 0) {
      // Short article: complete once its end is on screen.
      pct = rect.bottom <= window.innerHeight ? 100 : 0;
    } else {
      pct = Math.round(Math.min(1, Math.max(0, (headerH - rect.top) / scrollable)) * 100);
    }
    if (pct !== lastPct) {
      lastPct = pct;
      if (bar) bar.style.transform = `scaleX(${pct / 100})`;
      barWrap?.setAttribute('aria-valuenow', String(pct));
      if (ring) ring.style.strokeDashoffset = (RING_C * (1 - pct / 100)).toFixed(2);
      if (ringText) ringText.textContent = `${pct}%`;
      for (const l of pctLabels) l.textContent = `${pct}%`;
    }

    if (!headings.length || !links.length) return;
    const trigger = headerH + 32;
    let active = headings[0].id;
    for (const h of headings) {
      if (h.getBoundingClientRect().top <= trigger) active = h.id;
      else break;
    }
    const atBottom = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2;
    if (atBottom && rect.bottom <= window.innerHeight) active = headings[headings.length - 1].id;
    if (active !== lastActive) {
      lastActive = active;
      for (const l of links) {
        if (l.dataset.tocLink === active) l.setAttribute('aria-current', 'location');
        else l.removeAttribute('aria-current');
      }
      revealActive('.toc-desktop');
    }
  }
  /** Keep the active entry of a scrollable TOC list in view. */
  function revealActive(scope: string) {
    if (!lastActive) return;
    const current = document.querySelector<HTMLElement>(`${scope} [data-toc-link="${CSS.escape(lastActive)}"]`);
    const list = current?.closest('ul');
    if (current && list && list.scrollHeight > list.clientHeight) {
      const top = current.offsetTop - list.offsetTop;
      if (top < list.scrollTop || top > list.scrollTop + list.clientHeight - 40) list.scrollTop = Math.max(0, top - 40);
    }
  }
  const schedule = () => {
    if (!pending) {
      pending = true;
      requestAnimationFrame(compute);
    }
  };
  window.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('resize', schedule, { passive: true });
  // Images, gists and comments change the layout after load.
  if ('ResizeObserver' in window) new ResizeObserver(schedule).observe(content);
  compute();

  // Mobile TOC closes after choosing a section.
  document.querySelectorAll<HTMLDetailsElement>('.toc-mobile').forEach((d) =>
    d.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('a')) d.open = false;
    }),
  );

  // Floating TOC (small screens): a sheet with the current section highlighted by the scroll spy.
  const sheet = document.getElementById('toc-sheet') as HTMLDialogElement | null;
  const fab = document.getElementById('toc-fab');
  if (sheet && fab) {
    fab.addEventListener('click', () => {
      sheet.showModal();
      fab.setAttribute('aria-expanded', 'true');
      revealActive('#toc-sheet');
      (sheet.querySelector<HTMLElement>('[aria-current="location"]') ?? sheet.querySelector<HTMLElement>('a'))?.focus();
    });
    sheet.addEventListener('close', () => fab.setAttribute('aria-expanded', 'false'));
    sheet.addEventListener('click', (e) => {
      const target = e.target as HTMLElement;
      if (target === sheet || target.closest('a') || target.closest('[data-sheet-close]')) sheet.close();
    });
  }

  initBackLink();
  initCodeBlocks(content);
  initTables(content);
  initImageZoom(content);
}

/**
 * "목록으로 돌아가기": return to the list the reader came from (filters, "더 보기" count and
 * scroll position are restored by archive.ts); direct visits keep the plain /posts/ link.
 */
function initBackLink() {
  const back = document.querySelector<HTMLAnchorElement>('[data-back-link]');
  if (!back) return;
  let saved: { url?: unknown } | null = null;
  try {
    saved = JSON.parse(sessionStorage.getItem(ARCHIVE_RETURN_KEY) ?? 'null');
  } catch {
    return;
  }
  const url = typeof saved?.url === 'string' ? saved.url : '';
  // Only same-site archive URLs (never an arbitrary stored value).
  if (!/^\/posts\/(\?[^#]*)?$/.test(url)) return;
  back.href = url;
  back.addEventListener('click', (e) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    try {
      sessionStorage.setItem(ARCHIVE_RESTORE_KEY, '1');
    } catch {
      /* storage unavailable: the filters still come back through the URL */
    }
  });
}

const COLLAPSE_LINES = 30;

function initCodeBlocks(content: HTMLElement) {
  // Code copy buttons (rendered hidden at build time).
  content.querySelectorAll<HTMLButtonElement>('[data-copy-code]').forEach((btn) => {
    btn.hidden = false;
    btn.setAttribute('aria-label', '코드 복사');
    btn.addEventListener('click', async () => {
      const code = btn.closest('figure')?.querySelector('pre code');
      const ok = await copyText(code?.textContent ?? '');
      btn.dataset.state = ok ? 'done' : 'error';
      btn.textContent = ok ? '복사됨' : '실패';
      showToast(ok ? '코드가 복사되었습니다' : '복사에 실패했습니다', ok ? 'ok' : 'error');
      window.setTimeout(() => {
        btn.textContent = '복사';
        delete btn.dataset.state;
      }, 1800);
    });
  });

  content.querySelectorAll<HTMLElement>('figure.code-block').forEach((figure, i) => {
    const pre = figure.querySelector<HTMLPreElement>('pre');
    const head = figure.querySelector<HTMLElement>('.code-head');
    const copy = head?.querySelector<HTMLButtonElement>('[data-copy-code]');
    if (!pre || !head) return;

    // Line wrap toggle, only where lines actually overflow.
    const tools = document.createElement('span');
    tools.className = 'code-tools';
    const wrap = document.createElement('button');
    wrap.type = 'button';
    wrap.className = 'code-copy';
    wrap.textContent = '줄바꿈';
    wrap.setAttribute('aria-pressed', 'false');
    wrap.setAttribute('aria-label', '코드 줄바꿈');
    wrap.hidden = pre.scrollWidth <= pre.clientWidth + 1;
    wrap.addEventListener('click', () => {
      const on = pre.classList.toggle('is-wrapped');
      wrap.setAttribute('aria-pressed', String(on));
    });
    if (copy) copy.replaceWith(tools);
    tools.append(wrap);
    if (copy) tools.append(copy);
    else head.append(tools);
    if ('ResizeObserver' in window) {
      new ResizeObserver(() => {
        if (!pre.classList.contains('is-wrapped')) wrap.hidden = pre.scrollWidth <= pre.clientWidth + 1;
      }).observe(pre);
    }

    // Long code: show a preview with an expand button.
    const lines = pre.querySelectorAll('.line').length || (pre.textContent ?? '').split('\n').length;
    if (lines <= COLLAPSE_LINES) return;
    if (!pre.id) pre.id = `code-${i + 1}`;
    figure.classList.add('is-collapsed');
    const expand = document.createElement('button');
    expand.type = 'button';
    expand.className = 'code-expand';
    expand.setAttribute('aria-controls', pre.id);
    const label = (open: boolean) => {
      expand.textContent = open ? '코드 접기' : `전체 코드 펼치기 (${lines}줄)`;
      expand.setAttribute('aria-expanded', String(open));
    };
    label(false);
    expand.addEventListener('click', () => {
      const open = figure.classList.toggle('is-collapsed') === false;
      label(open);
      if (!open) figure.scrollIntoView({ block: 'nearest' });
    });
    figure.append(expand);
  });
}

/** Wide tables scroll on their own; say so and show edge shadows when they overflow. */
function initTables(content: HTMLElement) {
  const scrollers = Array.from(content.querySelectorAll<HTMLElement>('.table-scroll, :not(.table-scroll) > table')).filter(
    (el) => !el.closest('.gist'),
  );
  for (const el of scrollers) {
    const hint = document.createElement('div');
    hint.className = 'table-hint';
    hint.textContent = '← 좌우로 스크롤 →';
    hint.hidden = true;
    el.before(hint);
    const check = () => {
      const over = el.scrollWidth > el.clientWidth + 1;
      hint.hidden = !over;
      el.classList.toggle('is-scrollable', over);
      if (over) el.tabIndex = 0;
      else el.removeAttribute('tabindex');
    };
    check();
    if ('ResizeObserver' in window) new ResizeObserver(check).observe(el);
  }
}

/** Click an image to view it full size (images that are links keep their link). */
function initImageZoom(content: HTMLElement) {
  const images = Array.from(content.querySelectorAll<HTMLImageElement>('img')).filter((img) => !img.closest('a, .gist'));
  if (!images.length || typeof HTMLDialogElement !== 'function') return;
  const dialog = document.createElement('dialog');
  dialog.className = 'image-zoom';
  dialog.setAttribute('aria-label', '이미지 크게 보기');
  const big = document.createElement('img');
  big.alt = '';
  dialog.append(big);
  dialog.addEventListener('click', () => dialog.close());
  document.body.append(dialog);
  for (const img of images) {
    img.dataset.zoomable = '';
    img.tabIndex = 0;
    img.setAttribute('role', 'button');
    img.setAttribute('aria-label', `${img.alt ? `${img.alt} — ` : ''}이미지 크게 보기`);
    const open = () => {
      big.src = img.currentSrc || img.src;
      big.alt = img.alt;
      dialog.showModal();
    };
    img.addEventListener('click', open);
    img.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        open();
      }
    });
  }
}
