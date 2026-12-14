/**
 * Article reader behaviour: reading progress (article content only), scroll spy,
 * the mobile table of contents (inline + floating sheet), the "back to list" link,
 * reading settings, and code/table/image helpers (see reader-code.ts, image-viewer.ts).
 */
import {
  ARCHIVE_RESTORE_KEY,
  ARCHIVE_RETURN_KEY,
  LIST_PATH,
  carryStateAcrossHashChanges,
  isListState,
  isReturnState,
  patchHistoryState,
  putSession,
  samePath,
  takeSession,
  type ListState,
} from './archive-return';
import { initCodeBlocks } from './reader-code';
import { initImageViewer } from './image-viewer';
import { initReaderSettings, loadPrefs } from './reader-settings';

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
  const fab = document.getElementById('toc-fab');
  let lastPct = -1;
  let lastActive: string | null = null;
  let pending = false;
  let lastY = window.scrollY;
  let fabState = '';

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
    updateFab(rect, headerH);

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
  /**
   * Floating TOC (small screens): hidden before the reader reaches the article body and once the
   * body has ended (comments, prev/next links); compact while scrolling down, full when scrolling up.
   */
  function updateFab(rect: DOMRect, headerH: number) {
    if (!fab) return;
    const y = window.scrollY;
    const dy = y - lastY;
    lastY = y;
    const inBody = rect.top < headerH + 120 && rect.bottom > window.innerHeight * 0.55;
    let next = !inBody ? 'hidden' : dy > 6 ? 'compact' : dy < -6 ? 'full' : fabState === 'hidden' || !fabState ? 'full' : fabState;
    if (fab.getAttribute('aria-expanded') === 'true') next = fabState || 'full';
    if (next !== fabState) {
      fabState = next;
      fab.dataset.state = next;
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

  // Floating TOC sheet with the current section highlighted by the scroll spy.
  const sheet = document.getElementById('toc-sheet') as HTMLDialogElement | null;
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

  carryStateAcrossHashChanges();
  initBackLink();
  const prefs = loadPrefs();
  const code = initCodeBlocks(content, prefs);
  initReaderSettings(prefs, {
    onWrap: (on) => code.setWrapAll(on),
    onCollapse: (on) => code.setCollapseEnabled(on),
    onReset: (next) => code.reset(next),
  });
  initTables(content);
  initImageViewer(content);
}

/**
 * "목록으로 돌아가기": return to the exact list view the reader came from (filters, "더 보기" count,
 * scroll position — restored by archive.ts). The list state is accepted only when it was addressed
 * to this article and the page was opened from the list; it is then attached to this page's own
 * history entry. Any other entry (direct visit, home, related posts) gets the plain /posts/ link.
 */
function initBackLink() {
  const back = document.querySelector<HTMLAnchorElement>('[data-back-link]');
  if (!back) return;
  let listState: ListState | null = null;
  const fromEntry = (history.state as { archiveReturn?: unknown } | null)?.archiveReturn;
  if (isListState(fromEntry)) listState = fromEntry;
  // Always consumed, so a stale hand-off can never reach a later article.
  const handoff = takeSession(ARCHIVE_RETURN_KEY, isReturnState);
  if (!listState && handoff && samePath(handoff.targetPath, location.pathname) && cameFromList()) {
    listState = { url: handoff.url, limit: handoff.limit, scrollY: handoff.scrollY };
    patchHistoryState({ archiveReturn: listState });
  }
  if (!listState) return;
  const state = listState;
  back.href = state.url;
  back.addEventListener('click', (e) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    putSession(ARCHIVE_RESTORE_KEY, state);
  });
}

function cameFromList(): boolean {
  try {
    const ref = new URL(document.referrer);
    return ref.origin === location.origin && samePath(ref.pathname, LIST_PATH);
  } catch {
    return false;
  }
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
