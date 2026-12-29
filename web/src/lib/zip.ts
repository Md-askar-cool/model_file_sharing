import { zipSync } from "fflate";

export interface SelectedFileItem {
  file: File;
  relativePath: string;
  isFolderBundle?: boolean;
}

/**
 * Recursively collects files from drag-and-drop DataTransferItemList, preserving folder paths.
 */
export async function extractFilesFromDataTransfer(items: DataTransferItemList): Promise<SelectedFileItem[]> {
  const results: SelectedFileItem[] = [];

  async function walkEntry(entry: FileSystemEntry, prefix = ""): Promise<void> {
    if (entry.isFile) {
      const fileEntry = entry as FileSystemFileEntry;
      const file = await new Promise<File>((resolve, reject) => {
        fileEntry.file(resolve, reject);
      });
      const relativePath = prefix ? `${prefix}/${file.name}` : file.name;
      results.push({ file, relativePath });
    } else if (entry.isDirectory) {
      const dirEntry = entry as FileSystemDirectoryEntry;
      const reader = dirEntry.createReader();
      const nextPrefix = prefix ? `${prefix}/${dirEntry.name}` : dirEntry.name;
      while (true) {
        const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => {
          reader.readEntries(resolve, reject);
        });
        if (batch.length === 0) break;
        for (const child of batch) {
          await walkEntry(child, nextPrefix);
        }
      }
    }
  }

  const entries: FileSystemEntry[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item.kind !== "file") continue;
    const entry = item.webkitGetAsEntry?.();
    if (entry) {
      entries.push(entry);
    } else {
      const f = item.getAsFile();
      if (f) results.push({ file: f, relativePath: f.name });
    }
  }

  for (const entry of entries) {
    await walkEntry(entry);
  }
  return results;
}

/**
 * Bundles multiple files from a folder into a single ZIP File (level 0 = fast store for P2P).
 */
export async function bundleFolderToZip(folderName: string, items: SelectedFileItem[]): Promise<File> {
  const entries: Record<string, Uint8Array> = {};
  for (const item of items) {
    const cleanPath = item.relativePath
      .replace(/\\/g, "/")
      .split("/")
      .filter((s) => s && s !== "." && s !== "..")
      .join("/");
    if (!cleanPath) continue;
    const buf = await item.file.arrayBuffer();
    entries[cleanPath] = new Uint8Array(buf);
  }
  const zipped = zipSync(entries, { level: 0 });
  const zipName = `${folderName.replace(/[^a-zA-Z0-9._-]+/g, "_") || "folder"}.zip`;
  return new File([zipped.buffer as ArrayBuffer], zipName, { type: "application/zip" });
}
