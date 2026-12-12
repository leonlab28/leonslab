/**
 * Signature storage for the PDF Handler.
 *
 * Security model:
 *  - Signatures are written ONLY to a folder on the user's own disk, through
 *    the File System Access API. The user picks a location; the site creates
 *    (or reuses) a dedicated sub-folder there.
 *  - Nothing is persisted by the site itself: no localStorage, no
 *    sessionStorage, no IndexedDB, no cookies, no network. Not even the folder
 *    handle is remembered — after a reload the user picks the folder again.
 *  - In memory, signatures live as Blobs + object URLs for the lifetime of the
 *    page and are released on `pagehide`.
 */

export interface Signature {
  id: string;
  /** File name inside the folder, or a label for session-only signatures. */
  name: string;
  blob: Blob;
  url: string;
  /** width / height */
  aspect: number;
  /** true when the PNG exists in the user's folder */
  inFolder: boolean;
}

// Minimal typings for the File System Access API (not yet in lib.dom for all TS versions).
interface FsWritable {
  write(data: Blob): Promise<void>;
  close(): Promise<void>;
}
interface FsFileHandle {
  kind: 'file';
  name: string;
  getFile(): Promise<File>;
  createWritable(): Promise<FsWritable>;
}
interface FsDirHandle {
  kind: 'directory';
  name: string;
  getDirectoryHandle(name: string, opts?: { create?: boolean }): Promise<FsDirHandle>;
  getFileHandle(name: string, opts?: { create?: boolean }): Promise<FsFileHandle>;
  removeEntry(name: string): Promise<void>;
  values(): AsyncIterable<FsFileHandle | FsDirHandle>;
  queryPermission?(opts: { mode: 'read' | 'readwrite' }): Promise<PermissionState>;
  requestPermission?(opts: { mode: 'read' | 'readwrite' }): Promise<PermissionState>;
}
type DirPicker = (opts?: { id?: string; mode?: 'read' | 'readwrite'; startIn?: string }) => Promise<FsDirHandle>;

export function folderAccessSupported(): boolean {
  return typeof (window as unknown as { showDirectoryPicker?: DirPicker }).showDirectoryPicker === 'function'
    && window.isSecureContext;
}

let idCounter = 0;
const nextId = () => `sig-${Date.now().toString(36)}-${(idCounter++).toString(36)}`;

async function measureAspect(url: string): Promise<number> {
  const img = new Image();
  img.src = url;
  await img.decode();
  return img.naturalHeight > 0 ? img.naturalWidth / img.naturalHeight : 3;
}

export class SignatureStore {
  private dir: FsDirHandle | null = null;
  private items: Signature[] = [];
  activeId: string | null = null;
  onChange: () => void = () => {};

  constructor(private folderName: string) {
    window.addEventListener('pagehide', () => this.wipe());
  }

  get list(): readonly Signature[] {
    return this.items;
  }
  get folderLabel(): string | null {
    return this.dir?.name ?? null;
  }
  get hasFolder(): boolean {
    return this.dir !== null;
  }
  get active(): Signature | null {
    return this.items.find((s) => s.id === this.activeId) ?? null;
  }
  get(id: string): Signature | undefined {
    return this.items.find((s) => s.id === id);
  }

  /** Ask the user for a location, create/reuse the signature folder, load its PNGs. */
  async pickFolder(): Promise<void> {
    const picker = (window as unknown as { showDirectoryPicker: DirPicker }).showDirectoryPicker;
    const parent = await picker({ id: 'leonslab-signatures', mode: 'readwrite', startIn: 'documents' });
    const dir = parent.name === this.folderName
      ? parent
      : await parent.getDirectoryHandle(this.folderName, { create: true });

    if (dir.requestPermission) {
      const state = await dir.requestPermission({ mode: 'readwrite' });
      if (state !== 'granted') throw new Error('permission-denied');
    }

    // Drop signatures that came from a previously chosen folder.
    for (const s of this.items.filter((s) => s.inFolder)) URL.revokeObjectURL(s.url);
    this.items = this.items.filter((s) => !s.inFolder);
    this.dir = dir;

    const loaded: Signature[] = [];
    for await (const entry of dir.values()) {
      if (entry.kind !== 'file' || !/\.png$/i.test(entry.name)) continue;
      const file = await entry.getFile();
      const url = URL.createObjectURL(file);
      try {
        loaded.push({ id: nextId(), name: entry.name, blob: file, url, aspect: await measureAspect(url), inFolder: true });
      } catch {
        URL.revokeObjectURL(url); // not a decodable image — skip it
      }
    }
    loaded.sort((a, b) => b.name.localeCompare(a.name)); // newest timestamped names first
    this.items = [...loaded, ...this.items];
    if (!this.active) this.activeId = this.items[0]?.id ?? null;
    this.onChange();
  }

  /** Add a signature. With `saveToFolder` it is written to disk first. */
  async add(blob: Blob, { saveToFolder, label }: { saveToFolder: boolean; label: string }): Promise<Signature> {
    let name = label;
    if (saveToFolder) {
      if (!this.dir) throw new Error('no-folder');
      const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-');
      name = `Unterschrift-${stamp}.png`;
      const fh = await this.dir.getFileHandle(name, { create: true });
      const w = await fh.createWritable();
      await w.write(blob);
      await w.close();
    }
    const url = URL.createObjectURL(blob);
    const sig: Signature = { id: nextId(), name, blob, url, aspect: await measureAspect(url), inFolder: saveToFolder };
    this.items = [sig, ...this.items];
    this.activeId = sig.id;
    this.onChange();
    return sig;
  }

  async remove(id: string): Promise<void> {
    const sig = this.get(id);
    if (!sig) return;
    if (sig.inFolder && this.dir) await this.dir.removeEntry(sig.name);
    URL.revokeObjectURL(sig.url);
    this.items = this.items.filter((s) => s.id !== id);
    if (this.activeId === id) this.activeId = this.items[0]?.id ?? null;
    this.onChange();
  }

  setActive(id: string): void {
    this.activeId = id;
    this.onChange();
  }

  /** Release everything held in memory. */
  wipe(): void {
    for (const s of this.items) URL.revokeObjectURL(s.url);
    this.items = [];
    this.activeId = null;
    this.dir = null;
  }
}
