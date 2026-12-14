/**
 * Code blocks in the reader: copy, per-block line wrap, and long-code collapse.
 *
 * Long code (> COLLAPSE_LINES lines) starts as a preview with a labelled expand button. The whole
 * code stays in the DOM (screen readers and copy get all of it) and:
 * - browser find (Ctrl+F) that lands in the hidden part scrolls the clipped <pre>; that scroll
 *   expands the block and keeps the match in place;
 * - which blocks the reader expanded is kept in this page's history entry (reload, back/forward);
 * - print shows everything (typography.css @media print);
 * - the reading settings can turn wrapping on for all blocks or collapsing off altogether.
 */
import { copyText, showToast } from './copy';
import { patchHistoryState } from './archive-return';

const COLLAPSE_LINES = 30;

export interface CodeController {
  setWrapAll(on: boolean): void;
  setCollapseEnabled(on: boolean): void;
  reset(prefs: { wrap: boolean; collapse: boolean }): void;
}

interface Collapsible {
  index: number;
  figure: HTMLElement;
  pre: HTMLPreElement;
  setOpen(open: boolean, byUser?: boolean): void;
}

function openFromHistory(): Set<number> {
  const v = (history.state as { codeOpen?: unknown } | null)?.codeOpen;
  return new Set(Array.isArray(v) ? v.filter((n): n is number => Number.isInteger(n)) : []);
}

export function initCodeBlocks(content: HTMLElement, prefs: { wrap: boolean; collapse: boolean }): CodeController {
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

  const wrapButtons: { pre: HTMLPreElement; btn: HTMLButtonElement }[] = [];
  const collapsibles: Collapsible[] = [];
  const userOpen = openFromHistory();
  let collapseEnabled = prefs.collapse;

  const saveOpen = () => patchHistoryState({ codeOpen: [...userOpen] });

  content.querySelectorAll<HTMLElement>('figure.code-block').forEach((figure, i) => {
    const pre = figure.querySelector<HTMLPreElement>('pre');
    const head = figure.querySelector<HTMLElement>('.code-head');
    const copy = head?.querySelector<HTMLButtonElement>('[data-copy-code]');
    if (!pre || !head) return;

    // Line wrap toggle, only where lines overflow (always shown while wrapped, to undo it).
    const tools = document.createElement('span');
    tools.className = 'code-tools';
    const wrap = document.createElement('button');
    wrap.type = 'button';
    wrap.className = 'code-copy';
    wrap.textContent = '줄바꿈';
    wrap.setAttribute('aria-label', '코드 줄바꿈');
    const syncWrap = () => {
      const on = pre.classList.contains('is-wrapped');
      wrap.setAttribute('aria-pressed', String(on));
      wrap.hidden = !on && pre.scrollWidth <= pre.clientWidth + 1;
    };
    wrap.addEventListener('click', () => {
      pre.classList.toggle('is-wrapped');
      syncWrap();
    });
    if (copy) copy.replaceWith(tools);
    tools.append(wrap);
    if (copy) tools.append(copy);
    else head.append(tools);
    if (prefs.wrap) pre.classList.add('is-wrapped');
    syncWrap();
    if ('ResizeObserver' in window) new ResizeObserver(syncWrap).observe(pre);
    wrapButtons.push({ pre, btn: wrap });

    // Long code: preview + expand button.
    const lines = pre.querySelectorAll('.line').length || (pre.textContent ?? '').split('\n').length;
    if (lines <= COLLAPSE_LINES) return;
    const index = collapsibles.length;
    if (!pre.id) pre.id = `code-${i + 1}`;

    const note = document.createElement('span');
    note.className = 'code-fold-note';
    head.querySelector('.code-lang')?.after(note);

    const expand = document.createElement('button');
    expand.type = 'button';
    expand.className = 'code-expand';
    expand.setAttribute('aria-controls', pre.id);
    figure.append(expand);

    const setOpen = (open: boolean, byUser = false) => {
      const collapsed = collapseEnabled && !open;
      figure.classList.toggle('is-collapsed', collapsed);
      figure.classList.toggle('is-collapsible', collapseEnabled);
      expand.hidden = !collapseEnabled;
      expand.textContent = collapsed ? `전체 코드 펼치기 (${lines}줄)` : '코드 접기';
      expand.setAttribute('aria-expanded', String(!collapsed));
      note.textContent = collapsed ? `${lines}줄 · 일부만 표시됨` : collapseEnabled ? `${lines}줄` : '';
      if (byUser) {
        if (open) userOpen.add(index);
        else userOpen.delete(index);
        saveOpen();
      }
    };
    expand.addEventListener('click', () => {
      const open = figure.classList.contains('is-collapsed');
      setOpen(open, true);
      if (!open) figure.scrollIntoView({ block: 'nearest' });
    });
    // Find-in-page (or anything else) scrolling inside the clipped preview: expand in place.
    pre.addEventListener('scroll', () => {
      if (!figure.classList.contains('is-collapsed') || pre.scrollTop <= 0) return;
      const shift = pre.scrollTop;
      setOpen(true, true);
      pre.scrollTop = 0;
      window.scrollBy({ top: shift, behavior: 'instant' });
    });

    collapsibles.push({ index, figure, pre, setOpen });
    setOpen(userOpen.has(index));
  });

  if (collapsibles.length) {
    // Store an explicit initial array so traversing back to the first entry is never mistaken for a new empty hash entry.
    if (!Array.isArray((history.state as { codeOpen?: unknown } | null)?.codeOpen)) saveOpen();
    window.addEventListener('popstate', () => {
      const restored = openFromHistory();
      userOpen.clear();
      for (const index of restored) userOpen.add(index);
      for (const c of collapsibles) c.setOpen(userOpen.has(c.index));
    });
  }

  return {
    setWrapAll(on) {
      for (const { pre, btn } of wrapButtons) {
        pre.classList.toggle('is-wrapped', on);
        btn.setAttribute('aria-pressed', String(on));
        btn.hidden = !on && pre.scrollWidth <= pre.clientWidth + 1;
      }
    },
    setCollapseEnabled(on) {
      collapseEnabled = on;
      for (const c of collapsibles) c.setOpen(userOpen.has(c.index));
    },
    reset(next) {
      const hadOpen = userOpen.size > 0 || Array.isArray((history.state as { codeOpen?: unknown } | null)?.codeOpen);
      userOpen.clear();
      if (hadOpen) saveOpen();
      this.setWrapAll(next.wrap);
      this.setCollapseEnabled(next.collapse);
    },
  };
}
