// Images attached to messages: remembered from the conversations the UI read, downloaded on demand with the
// account's token and cached on disk (so T3 can open them by path). Never sent anywhere by themselves.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ConnectorRegistry } from "./connectors/registry";
import type { Message, MessageFile } from "./model";
import type { Store } from "./store";

const REMEMBERED = 2000;
const EXT: Record<string, string> = {
  "image/png": "png", "image/jpeg": "jpg", "image/jpg": "jpg", "image/gif": "gif", "image/webp": "webp",
  "image/heic": "heic", "image/heif": "heif", "image/svg+xml": "svg", "image/bmp": "bmp", "image/tiff": "tiff",
};
/** File ids are the source's own (Slack: F0ABC…); anything else never reaches the disk. */
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

export interface FileRef {
  accountId: string;
  file: MessageFile;
}

export class FileCache {
  private known = new Map<string, FileRef>();

  constructor(private o: { store: Store; registry: ConnectorRegistry; dataDir: string }) {}

  /** Remembers the images of these messages (newest wins, bounded). */
  remember(messages: Message[]) {
    for (const m of messages) {
      for (const f of m.files ?? []) {
        if (!SAFE_ID.test(f.id)) continue;
        this.known.delete(`${m.accountId}|${f.id}`);
        this.known.set(`${m.accountId}|${f.id}`, { accountId: m.accountId, file: f });
      }
    }
    while (this.known.size > REMEMBERED) this.known.delete(this.known.keys().next().value!);
  }

  get(accountId: string, fileId: string): FileRef | undefined {
    return this.known.get(`${accountId}|${fileId}`);
  }

  /** Local path of the cached file (downloaded first when needed). Throws with a readable reason. */
  async path(ref: FileRef, thumb = false): Promise<{ path: string; mimetype: string }> {
    const { file, accountId } = ref;
    if (!SAFE_ID.test(file.id) || !SAFE_ID.test(accountId)) throw new Error("Imagen inválida.");
    const dir = join(this.o.dataDir, "files", accountId);
    const useThumb = thumb && !!file.thumb;
    const p = join(dir, `${file.id}${useThumb ? "-thumb" : ""}.${EXT[file.mimetype] ?? "img"}`);
    if (existsSync(p)) return { path: p, mimetype: file.mimetype };
    const account = this.o.store.get("account", accountId);
    const connector = account ? this.o.registry.get(account.kind) : undefined;
    if (!account || !connector) throw new Error("La cuenta de la imagen ya no está conectada.");
    if (!connector.downloadFile) throw new Error(`${connector.info.displayName} no permite descargar imágenes.`);
    const got = await connector.downloadFile(account, file, useThumb);
    mkdirSync(dir, { recursive: true });
    writeFileSync(p, got.bytes);
    return { path: p, mimetype: file.mimetype };
  }

  /** The bytes of the cached file, for the UI. */
  async read(ref: FileRef, thumb: boolean): Promise<{ bytes: Uint8Array; mimetype: string }> {
    const { path, mimetype } = await this.path(ref, thumb);
    return { bytes: new Uint8Array(readFileSync(path)), mimetype };
  }
}
