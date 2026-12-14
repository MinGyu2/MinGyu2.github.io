/**
 * Dev Logs archive filters. All posts are static HTML; this only hides and orders items.
 *
 * URL state (shareable): ?module=&submodule=&tag=&q=  plus  ?series=  and the legacy ?category=.
 * - Changing the primary module clears an incompatible submodule.
 * - ?submodule= alone implies its module (submodule IDs are globally unique).
 * - Links from other pages carry only their own filter, so an old keyword never leaks
 *   into a new view, while combinations chosen here are kept.
 * - A series is listed in series order (1 → N). The DOM itself is reordered (not CSS
 *   `order`), so keyboard and screen-reader order match what is shown, and the page
 *   limit applies after sorting.
 * - Return to the list: the current list URL, the number of posts revealed with
 *   "더 보기" and the scroll position are kept in history.state (browser back) and handed
 *   to the opened article only (see archive-return.ts).
 */
import {
  ARCHIVE_RESTORE_KEY,
  ARCHIVE_RETURN_KEY,
  isListState,
  putSession,
  takeSession,
  type ListState,
  type ReturnState,
} from './archive-return';

const PAGE_SIZE = 20;

export function initArchive() {
  const list = document.getElementById('log-list');
  const q = document.getElementById('log-filter-q') as HTMLInputElement | null;
  const tagSelect = document.getElementById('log-filter-tag') as HTMLSelectElement | null;
  const count = document.getElementById('log-filter-count');
  const empty = document.getElementById('log-empty');
  const more = document.getElementById('log-more') as HTMLButtonElement | null;
  const fulltext = document.getElementById('log-fulltext');
  const subGroup = document.getElementById('log-sub-group');
  const extra = document.getElementById('log-extra-chips');
  const reset = document.getElementById('log-reset') as HTMLButtonElement | null;
  const advancedToggle = document.getElementById('log-advanced-toggle') as HTMLButtonElement | null;
  const advanced = document.getElementById('log-advanced');
  const moduleChips = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-filter-module]'));
  const subChips = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-filter-submodule]'));
  /** Server order: newest first. */
  const items = Array.from(document.querySelectorAll<HTMLLIElement>('[data-log-item]'));
  if (!list || !q || !tagSelect) return;

  const labels = JSON.parse(document.getElementById('log-filter-labels')?.textContent || '{}') as {
    category?: Record<string, string>;
    series?: Record<string, string>;
  };
  const validModules = new Set(moduleChips.map((c) => c.dataset.filterModule ?? ''));
  const subToModule = new Map(subChips.map((c) => [c.dataset.filterSubmodule ?? '', c.dataset.module ?? '']));
  const tagLabels = new Map(Array.from(tagSelect.options).map((o) => [o.value, o.dataset.label ?? o.value]));

  const params = new URLSearchParams(location.search);
  const pick = (v: string | null, ok: (x: string) => boolean) => (v && ok(v) ? v : '');
  const state = {
    module: pick(params.get('module'), (v) => validModules.has(v)),
    submodule: pick(params.get('submodule'), (v) => subToModule.has(v)),
    tag: pick(params.get('tag'), (v) => v !== '' && tagLabels.has(v)),
    category: pick(params.get('category'), (v) => !!labels.category?.[v]),
    series: pick(params.get('series'), (v) => !!labels.series?.[v]),
    q: params.get('q') ?? '',
    limit: PAGE_SIZE,
  };
  if (state.submodule) {
    const owner = subToModule.get(state.submodule)!;
    if (!state.module) state.module = owner;
    else if (state.module !== owner) state.submodule = '';
  }
  q.value = state.q;
  tagSelect.value = state.tag;

  const listUrl = () => location.pathname + location.search;

  // Restore "더 보기" and scroll: browser back/reload (history.state) or the article's back link.
  let restoreScroll: number | null = null;
  const fromHistory = (history.state as { archive?: unknown } | null)?.archive;
  const handedBack = takeSession(ARCHIVE_RESTORE_KEY, isListState);
  const saved = [fromHistory, handedBack].find((v): v is ListState => isListState(v) && v.url === listUrl());
  if (saved) {
    state.limit = Math.max(PAGE_SIZE, Math.ceil(saved.limit / PAGE_SIZE) * PAGE_SIZE);
    restoreScroll = saved.scrollY;
  }

  function snapshot(): ListState {
    return { url: listUrl(), limit: state.limit, scrollY: Math.round(window.scrollY) };
  }

  function syncUrl() {
    const p = new URLSearchParams();
    if (state.module) p.set('module', state.module);
    if (state.submodule) p.set('submodule', state.submodule);
    if (state.tag) p.set('tag', state.tag);
    if (state.series) p.set('series', state.series);
    if (state.category) p.set('category', state.category);
    if (state.q.trim()) p.set('q', state.q.trim());
    const qs = p.toString();
    const url = qs ? `${location.pathname}?${qs}` : location.pathname;
    history.replaceState({ archive: { url, limit: state.limit, scrollY: Math.round(window.scrollY) } }, '', url);
  }

  /** Remember where the reader left the list, addressed to the article being opened. */
  function remember(link: HTMLAnchorElement) {
    const s = snapshot();
    history.replaceState({ archive: s }, '', s.url);
    const handoff: ReturnState = { ...s, targetPath: link.pathname };
    putSession(ARCHIVE_RETURN_KEY, handoff);
  }

  function renderExtraChips() {
    if (!extra) return;
    extra.replaceChildren();
    const add = (prefix: string, text: string, clear: () => void, tone = 'legacy') => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `filter-chip ${tone}`;
      b.textContent = `${prefix}${text} ×`;
      b.setAttribute('aria-label', `필터 해제: ${prefix}${text}`);
      b.addEventListener('click', () => {
        clear();
        state.limit = PAGE_SIZE;
        apply();
        q!.focus();
      });
      extra.append(b);
    };
    if (state.tag)
      add('#', tagLabels.get(state.tag) ?? state.tag, () => {
        state.tag = '';
        tagSelect!.value = '';
      }, 'active');
    if (state.series) add('연재: ', labels.series?.[state.series] ?? state.series, () => (state.series = ''));
    if (state.category) add('이전 카테고리: ', labels.category?.[state.category] ?? state.category, () => (state.category = ''));
    extra.hidden = !extra.childElementCount;
  }

  const seriesOrder = (li: HTMLLIElement) => Number(li.dataset.seriesOrder) || Number.MAX_SAFE_INTEGER;
  let currentOrder = items;

  /** Sort first (series order when a series is chosen, otherwise newest first) and move the DOM to match. */
  function ordered(): HTMLLIElement[] {
    const next = state.series ? [...items].sort((a, b) => seriesOrder(a) - seriesOrder(b)) : items;
    if (next.some((li, i) => li !== currentOrder[i])) list!.append(...next);
    currentOrder = next;
    return next;
  }

  function apply() {
    const terms = state.q.toLowerCase().split(/\s+/).filter(Boolean);
    let matched = 0;
    let shown = 0;
    for (const li of ordered()) {
      const d = li.dataset;
      const ok =
        (!state.module || d.module === state.module) &&
        (!state.submodule || d.submodule === state.submodule) &&
        (!state.series || d.series === state.series) &&
        (!state.category || (d.categories ?? '').split(' ').includes(state.category)) &&
        (!state.tag || (d.tags ?? '').split(' ').includes(state.tag)) &&
        terms.every((t) => (d.search ?? '').includes(t));
      if (ok) matched++;
      const visible = ok && shown < state.limit;
      if (visible) shown++;
      li.hidden = !visible;
    }
    moduleChips.forEach((c) => c.setAttribute('aria-pressed', String((c.dataset.filterModule ?? '') === state.module)));
    let anySub = false;
    subChips.forEach((c) => {
      const inModule = !!state.module && c.dataset.module === state.module;
      c.hidden = !inModule;
      anySub ||= inModule;
      c.setAttribute('aria-pressed', String(c.dataset.filterSubmodule === state.submodule));
    });
    if (subGroup) subGroup.hidden = !anySub;
    renderExtraChips();
    const filtered = !!(state.module || state.submodule || state.tag || state.series || state.category || state.q.trim());
    if (reset) reset.hidden = !filtered;
    if (count) count.textContent = filtered ? `${matched}개 / 전체 ${items.length}개` : `전체 ${items.length}개`;
    if (empty) empty.hidden = matched > 0;
    list!.hidden = matched === 0;
    if (more) {
      const rest = matched - shown;
      more.hidden = rest <= 0;
      more.textContent = `더 보기 (${rest}개 남음)`;
    }
    syncUrl();
  }

  moduleChips.forEach((c) =>
    c.addEventListener('click', () => {
      const next = c.dataset.filterModule ?? '';
      if (next !== state.module) state.submodule = ''; // clear incompatible submodule
      state.module = next;
      state.limit = PAGE_SIZE;
      apply();
      revealPressed();
    }),
  );
  subChips.forEach((c) =>
    c.addEventListener('click', () => {
      const id = c.dataset.filterSubmodule ?? '';
      state.submodule = state.submodule === id ? '' : id; // toggle
      state.limit = PAGE_SIZE;
      apply();
    }),
  );
  tagSelect.addEventListener('change', () => {
    state.tag = tagSelect.value;
    state.limit = PAGE_SIZE;
    apply();
  });
  q.addEventListener('input', () => {
    state.q = q.value;
    state.limit = PAGE_SIZE;
    apply();
  });
  document.querySelectorAll('[data-filter-reset]').forEach((b) =>
    b.addEventListener('click', () => {
      Object.assign(state, { module: '', submodule: '', tag: '', category: '', series: '', q: '', limit: PAGE_SIZE });
      q.value = '';
      tagSelect.value = '';
      apply();
      q.focus();
    }),
  );
  more?.addEventListener('click', () => {
    const before = currentOrder.filter((li) => !li.hidden).length;
    state.limit += PAGE_SIZE;
    apply();
    // Move focus to the first newly revealed post for keyboard users.
    currentOrder.filter((li) => !li.hidden)[before]?.querySelector<HTMLAnchorElement>('.post-card-link')?.focus();
  });
  fulltext?.addEventListener('click', () => {
    document.dispatchEvent(new CustomEvent('arc:search-open', { detail: state.q }));
  });

  // Mobile: tag filter lives in a collapsible "상세 필터" panel (always shown on wide screens).
  advancedToggle?.addEventListener('click', () => {
    const open = advancedToggle.getAttribute('aria-expanded') !== 'true';
    advancedToggle.setAttribute('aria-expanded', String(open));
    advanced?.classList.toggle('is-open', open);
    if (open) tagSelect.focus();
  });

  // Tag chips on cards filter in place instead of reloading the page.
  list.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const tagLink = (e.target as HTMLElement).closest<HTMLAnchorElement>('a[data-tag]');
    if (!tagLink) return;
    const key = tagLink.dataset.tag ?? '';
    if (!tagLabels.has(key)) return;
    e.preventDefault();
    state.tag = key;
    tagSelect.value = key;
    state.limit = PAGE_SIZE;
    apply();
    document.getElementById('logs-title')?.scrollIntoView({ block: 'start' });
    q.focus({ preventScroll: true });
  });

  // Leaving for an article (click, middle-click or the page being hidden): remember the list state.
  const onLeave = (e: MouseEvent) => {
    const link = (e.target as HTMLElement).closest<HTMLAnchorElement>('a.post-card-link');
    if (link) remember(link);
  };
  list.addEventListener('click', onLeave);
  list.addEventListener('auxclick', onLeave);
  window.addEventListener('pagehide', () => {
    const s = snapshot();
    history.replaceState({ archive: s }, '', s.url);
  });

  // Swipeable chip rows (small screens): show a fade/arrow while more chips are off to the right,
  // and bring the selected chip into view (e.g. a module chosen through the URL).
  const scrollers = Array.from(document.querySelectorAll<HTMLElement>('[data-chip-scroll]'));
  const syncOverflow = () => {
    for (const wrap of scrollers) {
      const row = wrap.querySelector<HTMLElement>('.chip-row');
      if (!row) continue;
      const more = row.scrollWidth - row.clientWidth - row.scrollLeft > 4;
      wrap.toggleAttribute('data-more', more);
    }
  };
  const revealPressed = () => {
    for (const wrap of scrollers) {
      const row = wrap.querySelector<HTMLElement>('.chip-row');
      const chip = row?.querySelector<HTMLElement>('[aria-pressed="true"]:not([hidden])');
      if (!row || !chip || row.scrollWidth <= row.clientWidth) continue;
      const left = chip.getBoundingClientRect().left - row.getBoundingClientRect().left + row.scrollLeft;
      const target = left - (row.clientWidth - chip.offsetWidth) / 2;
      row.scrollTo({ left: Math.max(0, target), behavior: 'instant' });
    }
    syncOverflow();
  };
  for (const wrap of scrollers) {
    const row = wrap.querySelector<HTMLElement>('.chip-row');
    row?.addEventListener('scroll', syncOverflow, { passive: true });
    wrap.querySelector('[data-chip-more]')?.addEventListener('click', () => row?.scrollBy({ left: row.clientWidth * 0.7, behavior: 'smooth' }));
  }
  window.addEventListener('resize', syncOverflow, { passive: true });

  if (restoreScroll !== null) history.scrollRestoration = 'manual';
  apply();
  revealPressed();
  if (restoreScroll !== null) restoreScrollTo(restoreScroll, list);
}

/**
 * Scroll back to where the reader was. The page keeps growing for a moment (web fonts, layout),
 * so re-apply while it settles, but stop as soon as the reader scrolls on their own.
 */
function restoreScrollTo(y: number, list: HTMLElement) {
  let active = true;
  const stop = () => (active = false);
  for (const type of ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const) {
    window.addEventListener(type, stop, { once: true, passive: true });
  }
  const go = () => {
    if (active && Math.abs(window.scrollY - y) > 2) window.scrollTo({ top: y, behavior: 'instant' });
  };
  requestAnimationFrame(go);
  window.addEventListener('load', go, { once: true });
  void document.fonts?.ready.then(go);
  if ('ResizeObserver' in window) {
    const ro = new ResizeObserver(go);
    ro.observe(list);
    window.setTimeout(() => {
      ro.disconnect();
      stop();
    }, 1500);
  }
}
