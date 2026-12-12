import { pdfStrings, fmt, type PdfLang, type PdfStringKey } from '../../i18n/pdf-handler';
import {
  loadSource, pageAspect, renderPage, buildPdf, destroySource, EncryptedPdfError,
  type Source, type PageItem, type Placement,
} from './engine';
import { SignatureStore, folderAccessSupported } from './signature-store';
import { SignaturePad } from './signature-pad';

const THUMB_WIDTH = 220;

export function initPdfHandler(root: HTMLElement): void {
  const lang = (document.documentElement.lang in pdfStrings ? document.documentElement.lang : 'de') as PdfLang;
  const S = pdfStrings[lang];
  const t = (k: PdfStringKey, vars?: Record<string, string | number>) => fmt(S[k], vars);

  const $ = <T extends Element>(sel: string, scope: ParentNode = document) => scope.querySelector<T>(sel)!;

  // ---- elements -----------------------------------------------------------
  const drop = $<HTMLLabelElement>('[data-drop]', root);
  const fileInput = $<HTMLInputElement>('[data-file-input]', root);
  const toolbar = $<HTMLElement>('[data-toolbar]', root);
  const summary = $<HTMLElement>('[data-summary]', root);
  const statusEl = $<HTMLElement>('[data-status]', root);
  const grid = $<HTMLOListElement>('[data-grid]', root);
  const cardTpl = $<HTMLTemplateElement>('[data-card-tpl]');

  const folderState = $<HTMLElement>('[data-folder-state]', root);
  const folderPick = $<HTMLButtonElement>('[data-folder-pick]', root);
  const folderBox = $<HTMLElement>('[data-folder-box]', root);
  const folderUnsupported = $<HTMLElement>('[data-folder-unsupported]', root);
  const sigList = $<HTMLUListElement>('[data-sig-list]', root);
  const sigEmpty = $<HTMLElement>('[data-sig-empty]', root);
  const sigPng = $<HTMLInputElement>('[data-sig-png]', root);

  const padDialog = $<HTMLDialogElement>('[data-pad-dialog]');
  const padCanvas = $<HTMLCanvasElement>('[data-pad]');
  const padMsg = $<HTMLElement>('[data-pad-msg]');
  const padSave = $<HTMLButtonElement>('[data-pad-save]');

  const editDialog = $<HTMLDialogElement>('[data-edit-dialog]');
  const editTitle = $<HTMLElement>('[data-edit-title]');
  const editStage = $<HTMLElement>('[data-edit-stage]');
  const editCanvas = $<HTMLCanvasElement>('[data-edit-canvas]');
  const editLayer = $<HTMLElement>('[data-edit-layer]');
  const editMsg = $<HTMLElement>('[data-edit-msg]');

  // ---- state --------------------------------------------------------------
  const sources = new Map<string, Source>();
  let pages: PageItem[] = [];
  let keyCounter = 0;
  let busy = false;
  const store = new SignatureStore(S.sigFolderName);
  let pad: SignaturePad | null = null;
  let editingKey: string | null = null;

  // A page restored from the back/forward cache has had its memory wiped
  // (see SignatureStore); start clean instead of showing stale UI.
  window.addEventListener('pageshow', (e) => { if (e.persisted) location.reload(); });

  // ---- helpers ------------------------------------------------------------
  function setStatus(msg: string, isError = false) {
    statusEl.textContent = msg;
    statusEl.classList.toggle('is-error', isError);
  }

  function download(bytes: Uint8Array | Blob, filename: string) {
    const blob = bytes instanceof Blob ? bytes : new Blob([bytes], { type: 'application/pdf' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  const baseName = (name: string) => name.replace(/\.pdf$/i, '') || 'dokument';

  const sigBytes = {
    async get(id: string) {
      const sig = store.get(id);
      return sig ? new Uint8Array(await sig.blob.arrayBuffer()) : null;
    },
  };

  // ---- loading ------------------------------------------------------------
  async function addFiles(files: FileList | File[]) {
    if (busy) return;
    busy = true;
    const list = Array.from(files);
    let lastError = '';
    for (const file of list) {
      const looksPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
      if (!looksPdf) { lastError = t('errNotPdf', { file: file.name }); continue; }
      setStatus(t('loading', { file: file.name }));
      try {
        const src = await loadSource(file);
        sources.set(src.id, src);
        for (let i = 0; i < src.pageCount; i++) {
          const item: PageItem = {
            key: `p${keyCounter++}`,
            srcId: src.id,
            index: i,
            aspect: await pageAspect(src, i),
            placements: [],
          };
          pages.push(item);
        }
        renderGrid();
      } catch (err) {
        console.error(err);
        lastError = err instanceof EncryptedPdfError
          ? t('errEncrypted', { file: file.name })
          : t('errLoad', { file: file.name });
      }
    }
    busy = false;
    setStatus(lastError, Boolean(lastError));
  }

  fileInput.addEventListener('change', () => {
    if (fileInput.files?.length) void addFiles(fileInput.files);
    fileInput.value = '';
  });
  $<HTMLButtonElement>('[data-add]', root).addEventListener('click', () => fileInput.click());

  // Drop zone + dropping anywhere on the tool
  let dragDepth = 0;
  const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');
  root.addEventListener('dragenter', (e) => { if (hasFiles(e)) { dragDepth++; drop.classList.add('is-over'); } });
  root.addEventListener('dragleave', (e) => { if (hasFiles(e) && --dragDepth <= 0) { dragDepth = 0; drop.classList.remove('is-over'); } });
  root.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  root.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    drop.classList.remove('is-over');
    if (e.dataTransfer?.files.length) void addFiles(e.dataTransfer.files);
  });

  // ---- grid ---------------------------------------------------------------
  const cards = new Map<string, HTMLLIElement>();
  const rendered = new Set<string>();
  let renderQueue: Promise<void> = Promise.resolve();

  function placementImg(p: Placement): HTMLImageElement | null {
    const sig = store.get(p.sigId);
    if (!sig) return null;
    const img = document.createElement('img');
    img.src = sig.url;
    img.alt = '';
    Object.assign(img.style, {
      left: `${p.x * 100}%`, top: `${p.y * 100}%`, width: `${p.w * 100}%`, height: `${p.h * 100}%`,
    });
    return img;
  }

  function paintOverlay(layer: HTMLElement, item: PageItem) {
    layer.replaceChildren(...item.placements.map(placementImg).filter((x): x is HTMLImageElement => !!x));
  }

  function makeCard(item: PageItem): HTMLLIElement {
    const li = cardTpl.content.firstElementChild!.cloneNode(true) as HTMLLIElement;
    li.dataset.key = item.key;
    const canvas = li.querySelector('canvas')!;
    canvas.style.aspectRatio = String(item.aspect);
    return li;
  }

  function renderGrid() {
    const hasPages = pages.length > 0;
    toolbar.hidden = !hasPages;
    drop.classList.toggle('is-compact', hasPages);
    summary.textContent = sources.size === 1
      ? t('summaryOne', { pages: pages.length })
      : t('summary', { pages: pages.length, files: sources.size });

    const ordered: HTMLLIElement[] = [];
    pages.forEach((item, i) => {
      let li = cards.get(item.key);
      if (!li) { li = makeCard(item); cards.set(item.key, li); }
      const src = sources.get(item.srcId)!;
      li.querySelector('.pdfh-card-num')!.textContent = t('pageOf', { n: i + 1 });
      const srcEl = li.querySelector<HTMLElement>('.pdfh-card-src')!;
      srcEl.textContent = t('sourceRef', { file: src.name, n: item.index + 1 });
      srcEl.title = srcEl.textContent;
      li.querySelector<HTMLButtonElement>('[data-act="left"]')!.disabled = i === 0;
      li.querySelector<HTMLButtonElement>('[data-act="right"]')!.disabled = i === pages.length - 1;
      li.setAttribute('aria-label', `${t('pageOf', { n: i + 1 })}, ${srcEl.textContent}`);
      paintOverlay(li.querySelector<HTMLElement>('.pdfh-layer')!, item);
      ordered.push(li);
    });
    // Drop cards of deleted pages
    for (const [key, li] of cards) {
      if (!pages.some((p) => p.key === key)) { cards.delete(key); rendered.delete(key); li.remove(); }
    }
    grid.replaceChildren(...ordered);

    for (const item of pages) {
      if (rendered.has(item.key)) continue;
      rendered.add(item.key);
      const canvas = cards.get(item.key)!.querySelector('canvas')!;
      const src = sources.get(item.srcId)!;
      renderQueue = renderQueue.then(() => renderPage(src, item.index, canvas, THUMB_WIDTH)).catch(console.error);
    }
  }

  function move(from: number, to: number) {
    if (to < 0 || to >= pages.length || from === to) return;
    const [item] = pages.splice(from, 1);
    pages.splice(to, 0, item);
    renderGrid();
  }

  function removeUnusedSources() {
    for (const [id, src] of sources) {
      if (!pages.some((p) => p.srcId === id)) { destroySource(src); sources.delete(id); }
    }
  }

  grid.addEventListener('click', async (e) => {
    const btn = (e.target as Element).closest<HTMLButtonElement>('[data-act]');
    if (!btn) return;
    const li = btn.closest<HTMLLIElement>('.pdfh-card')!;
    const idx = pages.findIndex((p) => p.key === li.dataset.key);
    if (idx < 0) return;
    const act = btn.dataset.act;
    if (act === 'left') { move(idx, idx - 1); cards.get(pages[idx - 1].key)?.querySelector<HTMLButtonElement>('[data-act="left"]:not(:disabled)')?.focus(); }
    else if (act === 'right') { move(idx, idx + 1); cards.get(pages[idx + 1].key)?.querySelector<HTMLButtonElement>('[data-act="right"]:not(:disabled)')?.focus(); }
    else if (act === 'delete') {
      pages.splice(idx, 1);
      removeUnusedSources();
      renderGrid();
      const next = pages[Math.min(idx, pages.length - 1)];
      if (next) cards.get(next.key)?.querySelector<HTMLButtonElement>('[data-act="delete"]')?.focus();
      setStatus('');
    } else if (act === 'save') {
      await exportPages([pages[idx]], `${baseName(sources.get(pages[idx].srcId)!.name)}-${S.pageSuffix}-${idx + 1}.pdf`);
    } else if (act === 'sign') {
      openEditor(pages[idx].key);
    }
  });

  // Drag & drop reordering
  let dragKey: string | null = null;
  const clearDropMarks = () => grid.querySelectorAll('.drop-before, .drop-after').forEach((el) => el.classList.remove('drop-before', 'drop-after'));
  grid.addEventListener('dragstart', (e) => {
    const li = (e.target as Element).closest<HTMLLIElement>('.pdfh-card');
    if (!li) return;
    dragKey = li.dataset.key ?? null;
    li.classList.add('is-dragging');
    e.dataTransfer?.setData('text/plain', dragKey ?? '');
    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
  });
  grid.addEventListener('dragover', (e) => {
    if (!dragKey) return;
    e.preventDefault();
    const li = (e.target as Element).closest<HTMLLIElement>('.pdfh-card');
    clearDropMarks();
    if (!li || li.dataset.key === dragKey) return;
    const r = li.getBoundingClientRect();
    li.classList.add(e.clientX < r.left + r.width / 2 ? 'drop-before' : 'drop-after');
  });
  grid.addEventListener('drop', (e) => {
    if (!dragKey) return;
    e.preventDefault();
    e.stopPropagation();
    const li = (e.target as Element).closest<HTMLLIElement>('.pdfh-card');
    const from = pages.findIndex((p) => p.key === dragKey);
    if (li && from >= 0 && li.dataset.key !== dragKey) {
      const after = li.classList.contains('drop-after');
      const [item] = pages.splice(from, 1);
      let to = pages.findIndex((p) => p.key === li.dataset.key);
      if (after) to += 1;
      pages.splice(to, 0, item);
    }
    clearDropMarks();
    renderGrid();
  });
  grid.addEventListener('dragend', () => {
    grid.querySelectorAll('.is-dragging').forEach((el) => el.classList.remove('is-dragging'));
    clearDropMarks();
    dragKey = null;
  });

  // ---- export -------------------------------------------------------------
  async function exportPages(list: PageItem[], filename: string) {
    if (busy) return;
    if (list.length === 0) { setStatus(t('emptyExport'), true); return; }
    busy = true;
    setStatus(t('exporting'));
    try {
      const bytes = await buildPdf(list, sources, sigBytes);
      download(bytes, filename);
      setStatus('');
    } catch (err) {
      console.error(err);
      setStatus(t('errExport'), true);
    } finally {
      busy = false;
    }
  }

  $<HTMLButtonElement>('[data-export]', root).addEventListener('click', () => {
    const names = new Set(pages.map((p) => sources.get(p.srcId)!.name));
    const name = names.size === 1 ? `${baseName([...names][0])}-${S.editedSuffix}.pdf` : `${S.mergedName}.pdf`;
    void exportPages(pages, name);
  });

  $<HTMLButtonElement>('[data-clear]', root).addEventListener('click', () => {
    if (!pages.length || !confirm(t('confirmClear'))) return;
    pages = [];
    removeUnusedSources();
    renderGrid();
    setStatus('');
  });

  // ---- signatures panel ---------------------------------------------------
  const supported = folderAccessSupported();
  if (!supported) {
    folderBox.hidden = true;
    folderUnsupported.hidden = false;
  }

  function renderSignatures() {
    folderState.textContent = store.hasFolder ? t('sigFolderActive', { name: store.folderLabel ?? '' }) : t('sigFolderNone');
    folderState.classList.toggle('is-set', store.hasFolder);
    folderPick.textContent = store.hasFolder ? t('sigFolderChange') : t('sigFolderPick');
    padSave.hidden = !supported;
    sigEmpty.hidden = store.list.length > 0;
    sigEmpty.textContent = supported ? t('sigEmpty') : t('sigEmptyNoFolder');

    sigList.replaceChildren(...store.list.map((sig) => {
      const li = document.createElement('li');
      li.className = 'pdfh-sig';
      li.classList.toggle('is-active', sig.id === store.activeId);

      const pick = document.createElement('button');
      pick.type = 'button';
      pick.className = 'pdfh-sig-pick';
      pick.setAttribute('aria-pressed', String(sig.id === store.activeId));
      pick.setAttribute('aria-label', `${t('sigUse')}: ${sig.name}`);
      const img = document.createElement('img');
      img.src = sig.url;
      img.alt = '';
      pick.append(img);
      pick.addEventListener('click', () => store.setActive(sig.id));

      const rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'pdfh-icon pdfh-icon-danger';
      rm.setAttribute('aria-label', `${t('sigRemove')}: ${sig.name}`);
      rm.title = t('sigRemove');
      rm.innerHTML = '<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>';
      rm.addEventListener('click', async () => {
        const msg = sig.inFolder ? t('sigConfirmRemoveFile', { name: sig.name }) : t('sigConfirmRemoveSession');
        if (!confirm(msg)) return;
        try {
          await store.remove(sig.id);
        } catch (err) {
          console.error(err);
          setStatus(t('sigFolderDenied'), true);
          return;
        }
        for (const p of pages) p.placements = p.placements.filter((pl) => pl.sigId !== sig.id);
        renderGrid();
      });

      const meta = document.createElement('div');
      meta.className = 'pdfh-sig-meta';
      const label = document.createElement('span');
      label.textContent = sig.inFolder ? t('sigSaved') : t('sigSessionOnly');
      meta.append(label);
      if (sig.id === store.activeId) {
        const active = document.createElement('strong');
        active.textContent = t('sigActive');
        meta.append(active);
      }
      li.append(pick, rm, meta);
      return li;
    }));
  }
  store.onChange = renderSignatures;
  renderSignatures();

  folderPick.addEventListener('click', async () => {
    try {
      await store.pickFolder();
      setStatus('');
    } catch (err) {
      if ((err as DOMException)?.name === 'AbortError') return; // user cancelled the picker
      console.error(err);
      setStatus(t('sigFolderDenied'), true);
    }
  });

  sigPng.addEventListener('change', async () => {
    const file = sigPng.files?.[0];
    sigPng.value = '';
    if (!file) return;
    await store.add(file, { saveToFolder: false, label: file.name });
  });

  // ---- draw dialog --------------------------------------------------------
  $<HTMLButtonElement>('[data-sig-draw]', root).addEventListener('click', () => {
    padMsg.textContent = '';
    padDialog.showModal();
    // Size the canvas after the dialog is laid out.
    requestAnimationFrame(() => {
      if (!pad) pad = new SignaturePad(padCanvas);
      else pad.resize();
    });
  });
  $<HTMLButtonElement>('[data-pad-clear]').addEventListener('click', () => pad?.clear());
  $<HTMLButtonElement>('[data-pad-cancel]').addEventListener('click', () => padDialog.close());

  async function padBlob(): Promise<Blob | null> {
    const blob = pad ? await pad.toBlob() : null;
    if (!blob) padMsg.textContent = t('padEmpty');
    return blob;
  }

  padSave.addEventListener('click', async () => {
    if (!store.hasFolder) {
      padMsg.textContent = t('padNoFolder');
      try { await store.pickFolder(); } catch (err) {
        if ((err as DOMException)?.name !== 'AbortError') padMsg.textContent = t('sigFolderDenied');
        return;
      }
      padMsg.textContent = '';
    }
    const blob = await padBlob();
    if (!blob) return;
    try {
      await store.add(blob, { saveToFolder: true, label: '' });
      padDialog.close();
    } catch (err) {
      console.error(err);
      padMsg.textContent = t('sigFolderDenied');
    }
  });
  $<HTMLButtonElement>('[data-pad-session]').addEventListener('click', async () => {
    const blob = await padBlob();
    if (!blob) return;
    await store.add(blob, { saveToFolder: false, label: t('sigSessionOnly') });
    padDialog.close();
  });
  $<HTMLButtonElement>('[data-pad-download]').addEventListener('click', async () => {
    const blob = await padBlob();
    if (blob) download(blob, `${lang === 'de' ? 'Unterschrift' : 'Signature'}.png`);
  });

  // ---- sign-page editor ---------------------------------------------------
  function editingItem(): PageItem | undefined {
    return pages.find((p) => p.key === editingKey);
  }

  function renderPlacements() {
    const item = editingItem();
    if (!item) return;
    editLayer.replaceChildren(...item.placements.map((p) => {
      const sig = store.get(p.sigId);
      const box = document.createElement('div');
      box.className = 'pdfh-place';
      box.dataset.id = p.id;
      Object.assign(box.style, { left: `${p.x * 100}%`, top: `${p.y * 100}%`, width: `${p.w * 100}%`, height: `${p.h * 100}%` });
      const img = document.createElement('img');
      img.src = sig?.url ?? '';
      img.alt = '';
      const handle = document.createElement('span');
      handle.className = 'pdfh-place-resize';
      handle.dataset.resize = '';
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'pdfh-place-remove';
      rm.setAttribute('aria-label', t('editRemove'));
      rm.textContent = '×';
      rm.addEventListener('click', (e) => {
        e.stopPropagation();
        item.placements = item.placements.filter((x) => x.id !== p.id);
        renderPlacements();
      });
      box.append(img, handle, rm);
      return box;
    }));
  }

  async function openEditor(key: string) {
    const item = pages.find((p) => p.key === key);
    if (!item) return;
    editingKey = key;
    editTitle.textContent = t('editTitle', { n: pages.indexOf(item) + 1 });
    editMsg.textContent = store.active ? '' : t('sigNeedOne');
    editDialog.showModal();
    const maxW = Math.min(editStage.parentElement!.clientWidth, 860);
    const maxH = window.innerHeight * 0.68;
    const cssWidth = Math.max(200, Math.min(maxW, maxH * item.aspect));
    editCanvas.style.width = `${cssWidth}px`;
    editStage.style.width = `${cssWidth}px`;
    renderPlacements();
    await renderPage(sources.get(item.srcId)!, item.index, editCanvas, cssWidth);
  }

  editDialog.addEventListener('close', () => {
    editingKey = null;
    renderGrid();
  });
  $<HTMLButtonElement>('[data-edit-done]').addEventListener('click', () => editDialog.close());

  let placeCounter = 0;
  let gesture: null | {
    mode: 'move' | 'resize';
    p: Placement;
    startX: number; startY: number;
    orig: Placement;
    rect: DOMRect;
  } = null;

  editStage.addEventListener('pointerdown', (e) => {
    const item = editingItem();
    if (!item) return;
    const target = e.target as Element;
    if (target.closest('.pdfh-place-remove')) return;
    const rect = editStage.getBoundingClientRect();
    const boxEl = target.closest<HTMLElement>('.pdfh-place');

    if (boxEl) {
      const p = item.placements.find((x) => x.id === boxEl.dataset.id);
      if (!p) return;
      e.preventDefault();
      editStage.setPointerCapture(e.pointerId);
      gesture = { mode: target.closest('[data-resize]') ? 'resize' : 'move', p, startX: e.clientX, startY: e.clientY, orig: { ...p }, rect };
      return;
    }

    // Click on empty page area: place the active signature there.
    const sig = store.active;
    if (!sig) { editMsg.textContent = t('sigNeedOne'); return; }
    editMsg.textContent = '';
    const w = 0.28;
    // Height as a fraction of page height keeps the image's own aspect ratio.
    const h = (w / sig.aspect) * item.aspect;
    const cx = (e.clientX - rect.left) / rect.width;
    const cy = (e.clientY - rect.top) / rect.height;
    item.placements.push({
      id: `pl${placeCounter++}`,
      sigId: sig.id,
      x: clamp(cx - w / 2, 0, 1 - w),
      y: clamp(cy - h / 2, 0, Math.max(0, 1 - h)),
      w, h,
    });
    renderPlacements();
  });

  editStage.addEventListener('pointermove', (e) => {
    if (!gesture) return;
    const { p, orig, rect } = gesture;
    const dx = (e.clientX - gesture.startX) / rect.width;
    const dy = (e.clientY - gesture.startY) / rect.height;
    if (gesture.mode === 'move') {
      p.x = clamp(orig.x + dx, 0, 1 - p.w);
      p.y = clamp(orig.y + dy, 0, 1 - p.h);
    } else {
      const ratio = orig.h / orig.w; // keep the signature's proportions
      const w = clamp(orig.w + dx, 0.04, 1 - orig.x);
      const h = w * ratio;
      if (orig.y + h <= 1) { p.w = w; p.h = h; }
    }
    const el = editLayer.querySelector<HTMLElement>(`[data-id="${p.id}"]`);
    if (el) Object.assign(el.style, { left: `${p.x * 100}%`, top: `${p.y * 100}%`, width: `${p.w * 100}%`, height: `${p.h * 100}%` });
  });
  const endGesture = () => { gesture = null; };
  editStage.addEventListener('pointerup', endGesture);
  editStage.addEventListener('pointercancel', endGesture);
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}
