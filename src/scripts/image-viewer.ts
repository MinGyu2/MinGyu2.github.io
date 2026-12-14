/**
 * Full-screen image viewer for article images (screenshots, diagrams, terminal captures).
 * - Opens at the "fit" size: the whole image on screen, but never smaller than it was in the article
 *   (tall screenshots are fitted to the width and scroll). "원본 크기" shows natural pixels (1:1).
 * - −/+ buttons, + / − / 0 keys, double click or double tap (fit ↔ 1:1 at the tapped point).
 * - Large images scroll inside the stage: touch scrolls natively, the mouse can drag to pan.
 * - Explicit close button; Esc and a click on the empty backdrop also close.
 * Images that are links keep their link; gist embeds are left alone.
 */
const STEP = 1.5;
const MAX_SCALE = 4;

export function initImageViewer(content: HTMLElement) {
  const images = Array.from(content.querySelectorAll<HTMLImageElement>('img')).filter((img) => !img.closest('a, .gist'));
  if (!images.length || typeof HTMLDialogElement !== 'function') return;

  const dialog = document.createElement('dialog');
  dialog.className = 'image-viewer';
  dialog.setAttribute('aria-label', '이미지 크게 보기');
  dialog.innerHTML = `
    <div class="iv-bar">
      <span class="iv-scale" aria-live="polite"></span>
      <div class="iv-actions">
        <button type="button" class="iv-btn" data-iv="out" aria-label="축소">−</button>
        <button type="button" class="iv-btn" data-iv="in" aria-label="확대">+</button>
        <button type="button" class="iv-btn iv-wide" data-iv="toggle"></button>
        <button type="button" class="iv-btn iv-wide" data-iv="close">닫기</button>
      </div>
    </div>
    <div class="iv-stage"><img alt="" draggable="false" /></div>`;
  document.body.append(dialog);
  const stage = dialog.querySelector<HTMLElement>('.iv-stage')!;
  const big = stage.querySelector('img')!;
  const label = dialog.querySelector<HTMLElement>('.iv-scale')!;
  const toggleBtn = dialog.querySelector<HTMLButtonElement>('[data-iv="toggle"]')!;

  let scale = 1;
  let fitted = true;
  /** Scale the image had in the article (rendered width / natural width). */
  let inlineScale = 0;

  const natural = () => ({ w: big.naturalWidth || 1, h: big.naturalHeight || 1 });
  const fitScale = () => {
    const { w, h } = natural();
    const style = getComputedStyle(stage);
    const sw = stage.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const sh = stage.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
    const contain = Math.min(sw / w, sh / h);
    // Never smaller than in the article, never wider than the screen, and never above MAX_SCALE.
    return Math.min(MAX_SCALE, sw / w, Math.max(contain, inlineScale));
  };
  const minScale = () => Math.min(fitScale(), 1);

  /** Apply a scale, keeping the stage point (px, py) — default: the centre — under the same image spot. */
  function apply(target: number, px = stage.clientWidth / 2, py = stage.clientHeight / 2) {
    const before = big.getBoundingClientRect();
    const stageRect = stage.getBoundingClientRect();
    const rx = before.width ? (stageRect.left + px - before.left) / before.width : 0.5;
    const ry = before.height ? (stageRect.top + py - before.top) / before.height : 0.5;
    scale = Math.min(MAX_SCALE, Math.max(minScale(), target));
    fitted = Math.abs(scale - fitScale()) < 0.001;
    const { w } = natural();
    big.style.width = `${Math.round(w * scale)}px`;
    stage.classList.toggle('is-pannable', stage.scrollWidth > stage.clientWidth + 1 || stage.scrollHeight > stage.clientHeight + 1);
    // Same image spot under the same stage point (stage is the offset parent; clamped by the browser).
    stage.scrollLeft = big.offsetLeft + rx * big.offsetWidth - px;
    stage.scrollTop = big.offsetTop + ry * big.offsetHeight - py;
    label.textContent = `${Math.round(scale * 100)}%`;
    // The toggle offers the most useful next view.
    const view = !fitted ? 'fit' : Math.abs(fitScale() - 1) > 0.02 ? 'one' : 'double';
    toggleBtn.dataset.next = view;
    toggleBtn.textContent = view === 'fit' ? '화면 맞춤' : view === 'one' ? '원본 크기' : '2배 확대';
    toggleBtn.setAttribute('aria-label', view === 'fit' ? '화면에 맞추기' : view === 'one' ? '원본 크기로 보기 (100%)' : '2배로 확대');
  }

  const fit = () => apply(fitScale());
  /** fit ↔ 1:1 (or 2× when the image already fits at 1:1). */
  function toggle(px?: number, py?: number) {
    const next = toggleBtn.dataset.next;
    apply(next === 'fit' ? fitScale() : next === 'one' ? 1 : 2, px, py);
  }

  dialog.addEventListener('click', (e) => {
    const onBackdrop = startedOnBackdrop;
    const wasDragged = dragged;
    startedOnBackdrop = false;
    dragged = false;
    const action = (e.target as HTMLElement).closest<HTMLElement>('[data-iv]')?.dataset.iv;
    if (action === 'close') dialog.close();
    else if (action === 'in') apply(scale * STEP);
    else if (action === 'out') apply(scale / STEP);
    else if (action === 'toggle') toggle();
    else if (e.target === stage && onBackdrop && !wasDragged) dialog.close();
  });
  dialog.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    if (e.key === '+' || e.key === '=') apply(scale * STEP);
    else if (e.key === '-') apply(scale / STEP);
    else if (e.key === '0') fit();
    else return;
    e.preventDefault();
  });

  // Double click (mouse) / double tap (touch) toggles at the pointer position.
  let lastPointerType = '';
  stage.addEventListener('dblclick', (e) => {
    if (lastPointerType === 'touch') return;
    const r = stage.getBoundingClientRect();
    toggle(e.clientX - r.left, e.clientY - r.top);
  });
  let lastTap = { t: 0, x: 0, y: 0 };
  stage.addEventListener('pointerup', (e) => {
    if (e.pointerType !== 'touch' || !e.isPrimary) return;
    const now = performance.now();
    if (now - lastTap.t < 320 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 30) {
      const r = stage.getBoundingClientRect();
      toggle(e.clientX - r.left, e.clientY - r.top);
      lastTap = { t: 0, x: 0, y: 0 };
    } else lastTap = { t: now, x: e.clientX, y: e.clientY };
  });

  // Mouse drag to pan (touch uses native scrolling).
  let drag: { x: number; y: number; left: number; top: number } | null = null;
  let dragged = false;
  let startedOnBackdrop = false;
  stage.addEventListener('pointerdown', (e) => {
    lastPointerType = e.pointerType;
    dragged = false;
    startedOnBackdrop = e.target === stage && e.button === 0 && e.isPrimary;
    if (e.pointerType !== 'mouse' || e.button !== 0 || !stage.classList.contains('is-pannable')) return;
    drag = { x: e.clientX, y: e.clientY, left: stage.scrollLeft, top: stage.scrollTop };
    stage.setPointerCapture(e.pointerId);
    stage.classList.add('is-dragging');
  });
  stage.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 3) dragged = true;
    stage.scrollLeft = drag.left - dx;
    stage.scrollTop = drag.top - dy;
  });
  const endDrag = () => {
    drag = null;
    stage.classList.remove('is-dragging');
  };
  stage.addEventListener('pointerup', endDrag);
  stage.addEventListener('pointercancel', () => {
    endDrag();
    startedOnBackdrop = false;
    dragged = false;
    lastTap = { t: 0, x: 0, y: 0 };
  });

  window.addEventListener('resize', () => {
    if (dialog.open && fitted) fit();
  });
  dialog.addEventListener('close', () => {
    endDrag();
    startedOnBackdrop = false;
    dragged = false;
    lastTap = { t: 0, x: 0, y: 0 };
    lastPointerType = '';
    big.removeAttribute('src');
    document.documentElement.style.overflow = '';
  });

  for (const img of images) {
    img.dataset.zoomable = '';
    img.tabIndex = 0;
    img.setAttribute('role', 'button');
    img.setAttribute('aria-label', `${img.alt ? `${img.alt} — ` : ''}이미지 크게 보기`);
    const open = async () => {
      inlineScale = img.naturalWidth ? img.getBoundingClientRect().width / img.naturalWidth : 0;
      big.alt = img.alt;
      big.style.width = '';
      big.src = img.currentSrc || img.src;
      document.documentElement.style.overflow = 'hidden';
      dialog.showModal();
      dialog.querySelector<HTMLButtonElement>('[data-iv="close"]')?.focus();
      try {
        await big.decode();
      } catch {
        /* broken image: still show the dialog with what the browser has */
      }
      if (dialog.open) fit();
    };
    img.addEventListener('click', () => void open());
    img.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        void open();
      }
    });
  }
}
