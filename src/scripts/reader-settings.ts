/**
 * Reader settings (font size, line height, code wrap, long-code collapse), saved per browser.
 * Size and line height are applied before first paint by an inline script in ArticleLayout
 * (same storage key and CSS variables), so changing them never causes a flash on load.
 */
export const READER_PREFS_KEY = 'arc_reader_prefs';
export const SIZE_MIN = 16;
export const SIZE_MAX = 22;
export const SIZE_DEFAULT = 18;

export interface ReaderPrefs {
  size: number;
  leading: 'normal' | 'wide';
  wrap: boolean;
  collapse: boolean;
}

const DEFAULTS: ReaderPrefs = { size: SIZE_DEFAULT, leading: 'normal', wrap: false, collapse: true };

export function loadPrefs(): ReaderPrefs {
  try {
    const v = JSON.parse(localStorage.getItem(READER_PREFS_KEY) ?? 'null') as Partial<ReaderPrefs> | null;
    if (!v || typeof v !== 'object') return { ...DEFAULTS };
    return {
      size: Number.isInteger(v.size) && v.size! >= SIZE_MIN && v.size! <= SIZE_MAX ? v.size! : DEFAULTS.size,
      leading: v.leading === 'wide' ? 'wide' : 'normal',
      wrap: v.wrap === true,
      collapse: v.collapse !== false,
    };
  } catch {
    return { ...DEFAULTS };
  }
}

function savePrefs(p: ReaderPrefs) {
  try {
    localStorage.setItem(READER_PREFS_KEY, JSON.stringify(p));
  } catch {
    /* private mode: settings last for this page only */
  }
}

function applyTypography(p: ReaderPrefs) {
  const root = document.documentElement.style;
  if (p.size === SIZE_DEFAULT) root.removeProperty('--prose-size');
  else root.setProperty('--prose-size', `${p.size / 16}rem`);
  if (p.leading === 'wide') root.setProperty('--prose-leading', '2');
  else root.removeProperty('--prose-leading');
}

export interface ReaderSettingsHooks {
  onWrap(on: boolean): void;
  onCollapse(on: boolean): void;
  onReset?(prefs: ReaderPrefs): void;
}

export function initReaderSettings(prefs: ReaderPrefs, hooks: ReaderSettingsHooks) {
  const toggle = document.getElementById('reader-settings-btn') as HTMLButtonElement | null;
  const panel = document.getElementById('reader-settings');
  if (!toggle || !panel) return;
  const sizeOut = panel.querySelector<HTMLOutputElement>('[data-rs-size]');
  const q = (name: string) => panel.querySelector<HTMLButtonElement>(`[data-rs="${name}"]`)!;

  function render() {
    if (sizeOut) sizeOut.textContent = `${prefs.size}px`;
    const smaller = q('smaller');
    const larger = q('larger');
    smaller.disabled = prefs.size <= SIZE_MIN;
    larger.disabled = prefs.size >= SIZE_MAX;
    // Keep keyboard focus inside the panel when stepping to min/max disables the active button.
    if (document.activeElement === smaller && smaller.disabled) larger.focus();
    else if (document.activeElement === larger && larger.disabled) smaller.focus();
    q('leading-normal').setAttribute('aria-pressed', String(prefs.leading === 'normal'));
    q('leading-wide').setAttribute('aria-pressed', String(prefs.leading === 'wide'));
    q('wrap').setAttribute('aria-checked', String(prefs.wrap));
    q('collapse').setAttribute('aria-checked', String(prefs.collapse));
  }
  function commit(patch: Partial<ReaderPrefs>, reset = false) {
    const before: ReaderPrefs = { ...prefs };
    Object.assign(prefs, patch);
    savePrefs(prefs);
    applyTypography(prefs);
    if (reset && hooks.onReset) {
      hooks.onReset({ ...prefs });
    } else {
      if (reset || before.wrap !== prefs.wrap) hooks.onWrap(prefs.wrap);
      if (reset || before.collapse !== prefs.collapse) hooks.onCollapse(prefs.collapse);
    }
    render();
  }

  const setOpen = (open: boolean, returnFocus = false) => {
    panel.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    if (open) panel.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
    else if (returnFocus) toggle.focus();
  };
  toggle.addEventListener('click', () => setOpen(toggle.getAttribute('aria-expanded') !== 'true'));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && toggle.getAttribute('aria-expanded') === 'true' && !document.querySelector('dialog[open]')) {
      setOpen(false, panel.contains(document.activeElement) || document.activeElement === toggle);
    }
  });
  document.addEventListener('click', (e) => {
    if (toggle.getAttribute('aria-expanded') === 'true' && !panel.contains(e.target as Node) && !toggle.contains(e.target as Node)) setOpen(false);
  });

  panel.addEventListener('click', (e) => {
    const action = (e.target as HTMLElement).closest<HTMLElement>('[data-rs]')?.dataset.rs;
    if (action === 'smaller') commit({ size: Math.max(SIZE_MIN, prefs.size - 1) });
    else if (action === 'larger') commit({ size: Math.min(SIZE_MAX, prefs.size + 1) });
    else if (action === 'leading-normal') commit({ leading: 'normal' });
    else if (action === 'leading-wide') commit({ leading: 'wide' });
    else if (action === 'wrap') commit({ wrap: !prefs.wrap });
    else if (action === 'collapse') commit({ collapse: !prefs.collapse });
    else if (action === 'reset') commit({ ...DEFAULTS }, true);
  });
  render();
}
