/**
 * Small pointer-driven signature pad. Draws smoothed strokes on a canvas and
 * exports a tightly cropped, transparent PNG.
 */
export class SignaturePad {
  private ctx: CanvasRenderingContext2D;
  private drawing = false;
  private points: { x: number; y: number }[] = [];
  private dirty = false;
  private ratio = 1;

  constructor(private canvas: HTMLCanvasElement, private ink = '#14213d') {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2d context unavailable');
    this.ctx = ctx;
    this.resize();
    canvas.addEventListener('pointerdown', this.onDown);
    canvas.addEventListener('pointermove', this.onMove);
    canvas.addEventListener('pointerup', this.onUp);
    canvas.addEventListener('pointercancel', this.onUp);
    canvas.addEventListener('pointerleave', this.onUp);
  }

  get isEmpty(): boolean {
    return !this.dirty;
  }

  /** Match the backing store to the CSS size. Clears the pad. */
  resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    this.ratio = Math.max(2, window.devicePixelRatio || 1);
    this.canvas.width = Math.max(1, Math.round(rect.width * this.ratio));
    this.canvas.height = Math.max(1, Math.round(rect.height * this.ratio));
    this.clear();
  }

  clear(): void {
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.ctx.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
    this.ctx.lineCap = 'round';
    this.ctx.lineJoin = 'round';
    this.ctx.strokeStyle = this.ink;
    this.ctx.fillStyle = this.ink;
    this.ctx.lineWidth = 2.4;
    this.dirty = false;
  }

  private pos(e: PointerEvent) {
    const r = this.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private onDown = (e: PointerEvent) => {
    e.preventDefault();
    this.canvas.setPointerCapture(e.pointerId);
    this.drawing = true;
    const p = this.pos(e);
    this.points = [p];
    // A dot for a single tap.
    this.ctx.beginPath();
    this.ctx.arc(p.x, p.y, this.ctx.lineWidth / 2, 0, Math.PI * 2);
    this.ctx.fill();
    this.dirty = true;
  };

  private onMove = (e: PointerEvent) => {
    if (!this.drawing) return;
    e.preventDefault();
    const p = this.pos(e);
    this.points.push(p);
    const n = this.points.length;
    if (n < 3) {
      const a = this.points[n - 2];
      this.ctx.beginPath();
      this.ctx.moveTo(a.x, a.y);
      this.ctx.lineTo(p.x, p.y);
      this.ctx.stroke();
      return;
    }
    // Quadratic curve through midpoints for smooth strokes.
    const p0 = this.points[n - 3];
    const p1 = this.points[n - 2];
    const p2 = this.points[n - 1];
    const m1 = { x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2 };
    const m2 = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
    this.ctx.beginPath();
    this.ctx.moveTo(m1.x, m1.y);
    this.ctx.quadraticCurveTo(p1.x, p1.y, m2.x, m2.y);
    this.ctx.stroke();
  };

  private onUp = () => {
    this.drawing = false;
    this.points = [];
  };

  /** Cropped transparent PNG of the ink, or null when empty. */
  async toBlob(): Promise<Blob | null> {
    if (!this.dirty) return null;
    const { width, height } = this.canvas;
    const data = this.ctx.getImageData(0, 0, width, height).data;
    let minX = width, minY = height, maxX = -1, maxY = -1;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (data[(y * width + x) * 4 + 3] > 8) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < 0) return null;
    const pad = Math.round(4 * this.ratio);
    minX = Math.max(0, minX - pad);
    minY = Math.max(0, minY - pad);
    maxX = Math.min(width - 1, maxX + pad);
    maxY = Math.min(height - 1, maxY + pad);
    const out = document.createElement('canvas');
    out.width = maxX - minX + 1;
    out.height = maxY - minY + 1;
    out.getContext('2d')!.drawImage(this.canvas, minX, minY, out.width, out.height, 0, 0, out.width, out.height);
    return new Promise((resolve) => out.toBlob((b) => resolve(b), 'image/png'));
  }
}
