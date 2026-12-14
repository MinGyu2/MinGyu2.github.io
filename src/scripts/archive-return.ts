/**
 * "Back to the list" state shared by the archive (archive.ts) and the article reader (article.ts).
 *
 * Flow:
 * 1. Clicking a post in /posts/ stores a one-shot ReturnState (list URL, "더 보기" count, scroll,
 *    and the path of the post being opened) in sessionStorage.
 * 2. The article takes (reads and removes) it. Only if it was meant for this article — same path,
 *    and the page was reached from the list — is it attached to this article's own history entry
 *    (history.state), so reload and back/forward keep it while other articles never see it.
 * 3. The article's back link hands the list state over once more (ARCHIVE_RESTORE_KEY) and the
 *    archive restores it when the URL matches.
 */
export const ARCHIVE_RETURN_KEY = 'arc:archive-return';
export const ARCHIVE_RESTORE_KEY = 'arc:archive-restore';
export const LIST_PATH = '/posts/';

export interface ListState {
  url: string;
  limit: number;
  scrollY: number;
}
export interface ReturnState extends ListState {
  targetPath: string;
}

export function isListState(v: unknown): v is ListState {
  const s = v as ListState | null;
  return (
    !!s &&
    typeof s.url === 'string' &&
    /^\/posts\/(\?[^#]*)?$/.test(s.url) && // same-site archive URLs only
    Number.isFinite(s.limit) &&
    Number.isFinite(s.scrollY)
  );
}

export function isReturnState(v: unknown): v is ReturnState {
  return isListState(v) && typeof (v as ReturnState).targetPath === 'string';
}

/** Compare URL paths regardless of percent-encoding (Korean slugs). */
export function samePath(a: string, b: string): boolean {
  const norm = (p: string) => {
    try {
      return decodeURI(p);
    } catch {
      return p;
    }
  };
  return norm(a) === norm(b);
}

/** Read and remove a one-shot sessionStorage entry. */
export function takeSession<T>(key: string, valid: (v: unknown) => v is T): T | null {
  try {
    const raw = sessionStorage.getItem(key);
    sessionStorage.removeItem(key);
    const v = JSON.parse(raw ?? 'null') as unknown;
    return valid(v) ? v : null;
  } catch {
    return null;
  }
}

export function putSession(key: string, value: unknown) {
  try {
    sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage unavailable: browser back still works through history.state */
  }
}

type EntryState = Record<string, unknown>;
const currentState = (): EntryState | null =>
  history.state && typeof history.state === 'object' ? (history.state as EntryState) : null;
/** Last state this page wrote, carried to entries created by in-page (#hash) navigation. */
let pageState: EntryState | null = null;

/** Merge into the current history entry's state without touching the URL. */
export function patchHistoryState(patch: EntryState) {
  pageState = { ...(currentState() ?? {}), ...patch };
  history.replaceState(pageState, '', location.href);
}

/**
 * In-page links (TOC, footnotes) create new history entries with an empty state. Copy this page's
 * state onto them (before popstate listeners like reader-code read history.state) so reload and
 * back/forward keep working from any section.
 */
export function carryStateAcrossHashChanges() {
  pageState ??= currentState();
  const sync = () => {
    const now = currentState();
    if (!now && pageState) history.replaceState(pageState, '', location.href);
    else if (now) pageState = now;
  };
  window.addEventListener('popstate', sync);
  window.addEventListener('hashchange', sync);
}
