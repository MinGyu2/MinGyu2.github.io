/**
 * Global search palette controller.
 * - Untrusted strings (the query, indexed text) are only ever written with
 *   textContent / createTextNode; Pagefind excerpts are parsed in an inert
 *   document and only their text and <mark> elements are copied.
 * - Keyboard handling ignores keys while an IME composition is active, so
 *   Korean input is never committed or navigated away from mid-syllable.
 * - Results always belong to the current query: typing clears the previous
 *   selection at once, and Enter pressed while a search is still running is
 *   bound to that search (its sequence number). It is acted on only when that
 *   same search settles; editing or clearing the query cancels it.
 * - If Pagefind (full text) cannot be loaded or fails, posts are still found by
 *   title, tags and classification from the static index, with a retry button.
 *   A failed static index is not cached as empty: it is requested again on the
 *   next search or retry, and concurrent requests share one promise.
 */
interface StaticItem {
  type: string;
  title: string;
  sub: string;
  url: string;
  keywords: string;
  recent?: boolean;
}
interface ResultItem {
  type: string;
  title: string;
  sub: string;
  url: string;
  excerpt?: string;
}
interface PagefindResult {
  data: () => Promise<{ url: string; excerpt: string; meta: Record<string, string> }>;
}
interface Pagefind {
  options: (o: Record<string, unknown>) => Promise<void>;
  init: () => Promise<void>;
  debouncedSearch: (q: string, o?: unknown, ms?: number) => Promise<{ results: PagefindResult[] } | null>;
}

const TYPE_TONE: Record<string, string> = {
  LOG: 't-cyan',
  PAGE: 't-muted',
  MODULE: 't-blue',
  SUBMODULE: 't-blue',
  SERIES: 't-mint',
  TAG: 't-amber',
  PROJECT: 't-amber',
  LAB: 't-mint',
};

export function initSearchPalette() {
  const dialog = document.getElementById('search-dialog') as HTMLDialogElement | null;
  const input = document.getElementById('search-input') as HTMLInputElement | null;
  const list = document.getElementById('search-results') as HTMLUListElement | null;
  const status = document.getElementById('search-status');
  const count = document.getElementById('search-count');
  if (!dialog || !input || !list || !status || !count) return;

  const retry = document.getElementById('search-retry') as HTMLButtonElement | null;

  let staticItems: StaticItem[] | null = null;
  let staticLoading: Promise<StaticItem[] | null> | null = null;
  let pagefind: Pagefind | null = null;
  let pagefindLoading: Promise<Pagefind | null> | null = null;
  let pagefindFailed = false;
  let attempt = 0;
  let items: ResultItem[] = [];
  let selected = -1;
  let composing = false;
  let opener: HTMLElement | null = null;
  let seq = 0;
  /** True while results for the current input are still being computed. */
  let busy = false;
  /** Enter was pressed while search #n was running: open its best result once that search settles. */
  let queuedEnterSeq: number | null = null;
  /** The user moved the selection with the arrow keys or the pointer for the current results. */
  let userSelected = false;

  /** Quick-link/post index. Resolves to null on failure (never cached, so it is retried). */
  function loadStatic(): Promise<StaticItem[] | null> {
    if (staticItems) return Promise.resolve(staticItems);
    staticLoading ??= (async () => {
      try {
        const res = await fetch('/search-index.json', attempt ? { cache: 'reload' } : undefined);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as unknown;
        if (!Array.isArray(data)) throw new Error('invalid index');
        staticItems = data as StaticItem[];
        return staticItems;
      } catch {
        return null;
      } finally {
        staticLoading = null;
      }
    })();
    return staticLoading;
  }

  function loadPagefind(): Promise<Pagefind | null> {
    if (pagefind || pagefindFailed) return Promise.resolve(pagefind);
    pagefindLoading ??= (async () => {
      try {
        // A retry gets a fresh URL: browsers may cache a failed module import.
        const path = attempt ? `/pagefind/pagefind.js?retry=${attempt}` : '/pagefind/pagefind.js';
        const mod = (await import(/* @vite-ignore */ path)) as Pagefind;
        await mod.options({ excerptLength: 22 });
        await mod.init();
        pagefind = mod;
      } catch {
        pagefindFailed = true;
      } finally {
        pagefindLoading = null;
      }
      return pagefind;
    })();
    return pagefindLoading;
  }

  function open(query = '') {
    if (dialog!.open) return;
    opener = document.activeElement as HTMLElement | null;
    document.documentElement.style.overflow = 'hidden';
    dialog!.showModal();
    input!.value = query;
    input!.focus();
    void update();
    void loadPagefind();
  }

  function close() {
    if (dialog!.open) dialog!.close();
  }

  dialog.addEventListener('close', () => {
    document.documentElement.style.overflow = '';
    seq++;
    busy = false;
    queuedEnterSeq = null;
    if (opener && document.contains(opener)) opener.focus();
    opener = null;
  });
  dialog.addEventListener('cancel', (e) => {
    if (composing) e.preventDefault();
  });
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) close();
  });
  dialog.querySelector('[data-search-close]')?.addEventListener('click', close);

  document.querySelectorAll<HTMLElement>('[data-search-open]').forEach((btn) =>
    btn.addEventListener('click', () => open(btn.dataset.searchQuery ?? '')),
  );
  document.addEventListener('arc:search-open', (e) => open((e as CustomEvent<string>).detail ?? ''));
  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if (dialog.open) close();
      else open();
    }
  });

  input.addEventListener('compositionstart', () => (composing = true));
  input.addEventListener('compositionend', () => {
    composing = false;
    void update();
  });
  input.addEventListener('input', () => void update());
  retry?.addEventListener('click', () => {
    // Retry whatever failed: the full-text index and/or the static index (never cached on failure).
    if (pagefindFailed) {
      pagefind = null;
      pagefindFailed = false;
    }
    attempt++;
    input!.focus();
    void update();
  });
  input.addEventListener('keydown', (e) => {
    if (e.isComposing || composing || e.keyCode === 229) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!items.length) return;
      const delta = e.key === 'ArrowDown' ? 1 : -1;
      userSelected = true;
      select((selected + delta + items.length) % items.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      // An explicit choice among the visible results is honoured right away; otherwise
      // wait for the search of what was typed instead of opening a stale result.
      if (busy && !(userSelected && items[selected])) {
        queuedEnterSeq = seq;
        setStatus('검색 중입니다… 결과가 준비되면 첫 번째 항목을 엽니다.');
        return;
      }
      go();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
  });

  function go() {
    const target = items[selected] ?? items[0];
    if (target) window.location.href = target.url;
  }

  function setStatus(text: string, canRetry = false) {
    status!.textContent = text;
    if (retry) retry.hidden = !canRetry;
  }

  function select(index: number) {
    selected = index;
    const options = list!.querySelectorAll<HTMLLIElement>('[role="option"]');
    options.forEach((el, i) => el.setAttribute('aria-selected', String(i === index)));
    const active = options[index];
    if (active) {
      input!.setAttribute('aria-activedescendant', active.id);
      active.scrollIntoView({ block: 'nearest' });
    } else {
      input!.removeAttribute('aria-activedescendant');
    }
  }

  function matchStatic(all: StaticItem[], q: string): StaticItem[] {
    if (!q) {
      return [...all.filter((i) => ['PAGE', 'PROJECT', 'LAB'].includes(i.type) && !i.recent), ...all.filter((i) => i.recent)];
    }
    return all
      .filter((i) => i.type !== 'LOG')
      .filter((i) => matches(i, q))
      .slice(0, 8);
  }

  function matches(i: StaticItem, q: string) {
    const hay = `${i.title} ${i.sub} ${i.keywords}`.toLowerCase();
    return q
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean)
      .every((t) => hay.includes(t));
  }

  /** Posts found by title, tags and classification only (used when full text is unavailable). */
  function matchPosts(all: StaticItem[], q: string): ResultItem[] {
    return all
      .filter((i) => i.type === 'LOG' && matches(i, q))
      .slice(0, 10)
      .map(toResult);
  }

  const toResult = (i: StaticItem): ResultItem => ({ type: i.type, title: i.title, sub: i.sub, url: i.url });

  async function fullText(q: string, mine: number): Promise<ResultItem[] | null | 'failed'> {
    const pf = await loadPagefind();
    if (mine !== seq) return null;
    if (!pf) return 'failed';
    try {
      const search = await pf.debouncedSearch(q, {}, 180);
      if (search === null || mine !== seq) return null; // superseded by a newer query
      const data = await Promise.all(search.results.slice(0, 10).map((r) => r.data()));
      if (mine !== seq) return null;
      return data.map((d) => ({
        type: d.meta.type || 'PAGE',
        title: d.meta.title || d.url,
        sub: d.meta.sub || '',
        url: d.url,
        excerpt: d.excerpt,
      }));
    } catch {
      return mine === seq ? 'failed' : null;
    }
  }

  async function update() {
    const mine = ++seq;
    const q = input!.value.trim();
    // The previous results no longer describe the input: drop the selection and any
    // Enter queued for an earlier query immediately.
    busy = true;
    userSelected = false;
    queuedEnterSeq = null;
    select(-1);
    const all = await loadStatic();
    if (mine !== seq) return;
    const staticFailed = all === null;

    const quick = staticFailed ? [] : matchStatic(all, q).map(toResult);
    if (!q) {
      settle(mine, quick, [], q, staticFailed ? '검색 목록을 불러오지 못했습니다. 네트워크 연결을 확인한 뒤 다시 시도해 주세요.' : '', staticFailed);
      return;
    }
    // Quick links are ready at once; full-text results follow.
    render(quick, [], q);
    setStatus('본문 검색 중…');

    const result = await fullText(q, mine);
    if (result === null) return; // superseded
    if (result !== 'failed') {
      settle(mine, quick, result, q, staticFailed ? '페이지·분류 바로가기를 불러오지 못해 본문 검색 결과만 표시합니다.' : '', staticFailed);
    } else if (!staticFailed) {
      settle(mine, quick, matchPosts(all, q), q, '본문 검색을 일시적으로 사용할 수 없어 제목과 태그에서 검색했습니다.', true, true);
    } else {
      settle(mine, [], [], q, '검색을 일시적으로 사용할 수 없습니다. 네트워크 연결을 확인한 뒤 다시 시도해 주세요.', true);
    }
  }

  /** Final results of search #mine; runs an Enter queued for this same search. */
  function settle(mine: number, quick: ResultItem[], articles: ResultItem[], q: string, note: string, canRetry = false, fallback = false) {
    if (mine !== seq) return;
    render(quick, articles, q, fallback);
    busy = false;
    if (note) setStatus(note, canRetry);
    else if (q && !items.length) setStatus(`"${q}"에 대한 검색 결과가 없습니다.`);
    else setStatus('');
    if (queuedEnterSeq === mine) {
      queuedEnterSeq = null;
      go();
    }
  }

  function appendExcerpt(target: HTMLElement, html: string) {
    const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
    doc.body.childNodes.forEach((node) => {
      if (node.nodeType === Node.TEXT_NODE) target.append(node.textContent ?? '');
      else if (node.nodeName === 'MARK') {
        const m = document.createElement('mark');
        m.textContent = node.textContent ?? '';
        target.append(m);
      } else target.append(node.textContent ?? '');
    });
  }

  function option(item: ResultItem, index: number) {
    const li = document.createElement('li');
    li.className = 'search-option';
    li.id = `search-opt-${index}`;
    li.dataset.resultType = item.type;
    li.setAttribute('role', 'option');
    li.setAttribute('aria-selected', 'false');
    const a = document.createElement('a');
    a.href = item.url;
    a.tabIndex = -1;
    const text = document.createElement('div');
    text.className = 'min-w-0';
    const title = document.createElement('div');
    title.className = 'text-desc font-medium t-heading truncate';
    title.textContent = item.title;
    text.append(title);
    if (item.sub) {
      const sub = document.createElement('div');
      sub.className = 'font-mono-code text-micro t-muted truncate mt-0.5';
      sub.textContent = item.sub;
      text.append(sub);
    }
    if (item.excerpt) {
      const ex = document.createElement('div');
      ex.className = 'text-sm t-body mt-1 line-clamp-2';
      appendExcerpt(ex, item.excerpt);
      text.append(ex);
    }
    const badge = document.createElement('span');
    badge.className = `shrink-0 font-mono-code text-micro px-2 py-0.5 rounded-sm border b-circuit ${TYPE_TONE[item.type] ?? 't-muted'}`;
    badge.textContent = item.type;
    a.append(text, badge);
    li.append(a);
    li.addEventListener('mousemove', () => {
      if (selected !== index) {
        userSelected = true;
        select(index);
      }
    });
    return li;
  }

  function group(label: string) {
    const li = document.createElement('li');
    li.className = 'search-group';
    li.setAttribute('role', 'presentation');
    li.textContent = label;
    return li;
  }

  function render(quick: ResultItem[], articles: ResultItem[], q: string, fallback = false) {
    // Keep an explicit pointer/arrow choice when the same entry is still listed.
    const keep = userSelected ? items[selected]?.url : undefined;
    items = [...quick, ...articles];
    list!.replaceChildren();
    let i = 0;
    if (quick.length) {
      list!.append(group(q ? '페이지 · 분류' : '바로가기 · 최근 글'));
      quick.forEach((it) => list!.append(option(it, i++)));
    }
    if (articles.length) {
      list!.append(group(fallback ? '게시글 · 제목과 태그' : '게시글 본문'));
      articles.forEach((it) => list!.append(option(it, i++)));
    }
    count!.textContent = `${items.length}개 결과`;
    const kept = keep ? items.findIndex((it) => it.url === keep) : -1;
    if (kept < 0) userSelected = false;
    select(kept >= 0 ? kept : items.length ? 0 : -1);
  }
}
