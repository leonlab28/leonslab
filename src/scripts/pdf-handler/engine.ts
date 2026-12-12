/**
 * PDF engine: reading (pdf.js) and writing (pdf-lib), all in the browser.
 * Both libraries are loaded lazily on first use so the page itself stays light.
 */
import type { PDFDocumentProxy } from 'pdfjs-dist';

type PdfJs = typeof import('pdfjs-dist');
type PdfLib = typeof import('pdf-lib');

let pdfjsPromise: Promise<PdfJs> | null = null;
let pdfLibPromise: Promise<PdfLib> | null = null;

function pdfjs(): Promise<PdfJs> {
  pdfjsPromise ??= (async () => {
    const lib = (await import('pdfjs-dist/legacy/build/pdf.mjs')) as unknown as PdfJs;
    const worker = (await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')).default;
    lib.GlobalWorkerOptions.workerSrc = worker;
    return lib;
  })();
  return pdfjsPromise;
}

function pdfLib(): Promise<PdfLib> {
  pdfLibPromise ??= import('pdf-lib');
  return pdfLibPromise;
}

export interface Source {
  id: string;
  name: string;
  bytes: Uint8Array;
  doc: PDFDocumentProxy;
  pageCount: number;
}

/** A signature placed on a page, in visual page fractions (top-left origin). */
export interface Placement {
  id: string;
  sigId: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PageItem {
  key: string;
  srcId: string;
  /** 0-based page index inside the source */
  index: number;
  /** visual width / height at rotation 0 of the viewer (respects /Rotate) */
  aspect: number;
  placements: Placement[];
}

export class EncryptedPdfError extends Error {}

let srcCounter = 0;
export async function loadSource(file: File): Promise<Source> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const lib = await pdfjs();
  // pdf.js transfers the buffer to its worker, so hand it a copy.
  const task = lib.getDocument({ data: bytes.slice(), isEvalSupported: false, disableFontFace: false });
  let doc: PDFDocumentProxy;
  try {
    doc = await task.promise;
  } catch (err) {
    if ((err as { name?: string })?.name === 'PasswordException') throw new EncryptedPdfError(file.name);
    throw err;
  }
  // pdf-lib cannot write encrypted files correctly; refuse them up front.
  const { PDFDocument } = await pdfLib();
  try {
    await PDFDocument.load(bytes, { updateMetadata: false });
  } catch (err) {
    await doc.destroy();
    if ((err as Error)?.constructor?.name === 'EncryptedPDFError' || /encrypted/i.test(String(err))) {
      throw new EncryptedPdfError(file.name);
    }
    throw err;
  }
  return { id: `src-${srcCounter++}`, name: file.name, bytes, doc, pageCount: doc.numPages };
}

export async function pageAspect(src: Source, index: number): Promise<number> {
  const page = await src.doc.getPage(index + 1);
  const vp = page.getViewport({ scale: 1 });
  return vp.width / vp.height;
}

/** Render a page into the given canvas at a CSS width. */
export async function renderPage(src: Source, index: number, canvas: HTMLCanvasElement, cssWidth: number): Promise<void> {
  const page = await src.doc.getPage(index + 1);
  const base = page.getViewport({ scale: 1 });
  const ratio = Math.min(3, window.devicePixelRatio || 1);
  const vp = page.getViewport({ scale: (cssWidth / base.width) * ratio });
  canvas.width = Math.floor(vp.width);
  canvas.height = Math.floor(vp.height);
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
}

export interface SignatureBytes {
  get(sigId: string): Promise<Uint8Array | null>;
}

/**
 * Build a new PDF from the given pages (in order), stamping placed signatures.
 */
export async function buildPdf(
  pages: PageItem[],
  sources: Map<string, Source>,
  signatures: SignatureBytes,
): Promise<Uint8Array> {
  const { PDFDocument, degrees } = await pdfLib();
  const out = await PDFDocument.create();
  const loaded = new Map<string, Awaited<ReturnType<typeof PDFDocument.load>>>();
  const embedded = new Map<string, Awaited<ReturnType<typeof out.embedPng>>>();

  for (const item of pages) {
    const src = sources.get(item.srcId);
    if (!src) continue;
    let srcDoc = loaded.get(src.id);
    if (!srcDoc) {
      srcDoc = await PDFDocument.load(src.bytes, { updateMetadata: false });
      loaded.set(src.id, srcDoc);
    }
    const [page] = await out.copyPages(srcDoc, [item.index]);
    out.addPage(page);
    if (item.placements.length === 0) continue;

    // Wrap the original content in q … Q so its graphics state can't leak
    // into the signature drawing appended after it.
    page.translateContent(0, 0);

    // pdf.js knows how visual coordinates map onto PDF user space (rotation,
    // crop box offset), so use its viewport for the conversion.
    const jsPage = await src.doc.getPage(item.index + 1);
    const vp = jsPage.getViewport({ scale: 1 });
    const rotation = ((jsPage.rotate % 360) + 360) % 360;

    for (const p of item.placements) {
      let img = embedded.get(p.sigId);
      if (!img) {
        const bytes = await signatures.get(p.sigId);
        if (!bytes) continue;
        img = await out.embedPng(bytes);
        embedded.set(p.sigId, img);
      }
      // Anchor: the image's visual bottom-left corner.
      const [ax, ay] = vp.convertToPdfPoint(p.x * vp.width, (p.y + p.h) * vp.height);
      page.drawImage(img, {
        x: ax,
        y: ay,
        width: p.w * vp.width,
        height: p.h * vp.height,
        rotate: degrees(rotation),
      });
    }
  }
  return out.save();
}

export function destroySource(src: Source): void {
  void src.doc.destroy();
}
