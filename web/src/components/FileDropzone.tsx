"use client";

import { useRef, useState } from "react";
import { Upload, FolderPlus, FilePlus, X, AlertTriangle } from "lucide-react";
import { formatBytes } from "@/lib/format";
import { quickCheckFileName } from "@/lib/inspector";
import { bundleFolderToZip, extractFilesFromDataTransfer, type SelectedFileItem } from "@/lib/zip";
import { SecurityBadge } from "./SecurityBadge";

interface FileDropzoneProps {
  items: SelectedFileItem[];
  onChange: (items: SelectedFileItem[]) => void;
  bundleFolders?: boolean;
  label?: string;
}

export function FileDropzone({
  items,
  onChange,
  bundleFolders = true,
  label = "Drop photos, videos, documents, apps or folders here",
}: FileDropzoneProps) {
  const [dragging, setDragging] = useState(false);
  const [zipping, setZipping] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  const addFiles = (newItems: SelectedFileItem[]) => {
    if (newItems.length === 0) return;
    onChange([...items, ...newItems]);
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const extracted = await extractFilesFromDataTransfer(e.dataTransfer.items);
    if (extracted.length === 0) return;

    const hasFolder = extracted.some((it) => it.relativePath.includes("/"));
    if (hasFolder && bundleFolders) {
      setZipping(true);
      try {
        const groups = new Map<string, SelectedFileItem[]>();
        const singles: SelectedFileItem[] = [];
        for (const it of extracted) {
          if (it.relativePath.includes("/")) {
            const top = it.relativePath.split("/")[0];
            if (!groups.has(top)) groups.set(top, []);
            groups.get(top)!.push(it);
          } else {
            singles.push(it);
          }
        }
        const bundled: SelectedFileItem[] = [...singles];
        for (const [folderName, list] of groups.entries()) {
          const zipFile = await bundleFolderToZip(folderName, list);
          bundled.push({ file: zipFile, relativePath: zipFile.name, isFolderBundle: true });
        }
        addFiles(bundled);
      } finally {
        setZipping(false);
      }
      return;
    }

    addFiles(extracted);
  };

  const handleFolderPick = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const list: SelectedFileItem[] = Array.from(files).map((f) => ({
      file: f,
      relativePath: (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name,
    }));
    if (bundleFolders && list.length > 0) {
      setZipping(true);
      try {
        const top = list[0].relativePath.split("/")[0] || "folder";
        const zipFile = await bundleFolderToZip(top, list);
        addFiles([{ file: zipFile, relativePath: zipFile.name, isFolderBundle: true }]);
      } finally {
        setZipping(false);
      }
    } else {
      addFiles(list);
    }
  };

  const totalSize = items.reduce((a, it) => a + it.file.size, 0);
  const riskyCount = items.filter((it) => quickCheckFileName(it.file.name).isRisky).length;

  return (
    <div className="space-y-3">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => void handleDrop(e)}
        className={`rounded-2xl border-2 border-dashed p-6 sm:p-7 text-center transition-all ${
          dragging
            ? "border-cyan-400 bg-cyan-500/10 scale-[1.01]"
            : "border-slate-700/80 bg-slate-900/40 hover:border-indigo-500/60 hover:bg-slate-900/60"
        }`}
      >
        <div className="w-12 h-12 mx-auto rounded-2xl bg-indigo-500/15 border border-indigo-400/25 flex items-center justify-center text-indigo-300">
          <Upload className="w-6 h-6" />
        </div>
        <p className="mt-3 text-sm font-medium text-slate-200">{zipping ? "Packaging folder…" : label}</p>
        <p className="mt-1 text-xs text-slate-400">
          Multiple files and entire folders supported.
        </p>

        <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium transition-colors"
          >
            <FilePlus className="w-4 h-4" />
            Choose Files
          </button>
          <button
            type="button"
            onClick={() => folderInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium border border-slate-700 transition-colors"
          >
            <FolderPlus className="w-4 h-4" />
            Choose Folder
          </button>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => {
            if (e.target.files) {
              addFiles(Array.from(e.target.files).map((f) => ({ file: f, relativePath: f.name })));
            }
            e.target.value = "";
          }}
        />
        <input
          ref={folderInputRef}
          type="file"
          multiple
          webkitdirectory="true"
          className="hidden"
          onChange={(e) => {
            void handleFolderPick(e.target.files);
            e.target.value = "";
          }}
        />
      </div>

      {items.length > 0 && (
        <div className="rounded-xl bg-slate-900/60 border border-slate-800 p-3 space-y-2">
          <div className="flex items-center justify-between text-xs px-1">
            <span className="text-slate-300 font-medium">
              {items.length} item{items.length === 1 ? "" : "s"} selected ({formatBytes(totalSize)})
            </span>
            <button
              type="button"
              onClick={() => onChange([])}
              className="text-slate-400 hover:text-rose-300 transition-colors"
            >
              Clear all
            </button>
          </div>

          {riskyCount > 0 && (
            <div className="flex items-center gap-2 rounded-lg bg-amber-500/10 border border-amber-500/30 px-2.5 py-1.5 text-[11px] text-amber-200">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-400" />
              <span>
                {riskyCount} risky file type{riskyCount === 1 ? "" : "s"} included — recipients will see a warning before downloading.
              </span>
            </div>
          )}

          <div className="max-h-44 overflow-y-auto space-y-1 pr-1">
            {items.map((it, idx) => {
              const check = quickCheckFileName(it.file.name);
              return (
                <div
                  key={`${it.relativePath}-${idx}`}
                  className="flex items-center justify-between gap-2 rounded-lg bg-slate-950/60 px-2.5 py-1.5 text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <span className="text-slate-200 truncate block">{it.relativePath || it.file.name}</span>
                    <span className="text-[10px] text-slate-500">
                      {formatBytes(it.file.size)}
                      {it.isFolderBundle ? " · Folder archive" : ""}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {check.isRisky && <SecurityBadge status="risky_type" compact title={check.reasons.join(" ")} />}
                    <button
                      type="button"
                      onClick={() => onChange(items.filter((_, i) => i !== idx))}
                      className="p-1 text-slate-500 hover:text-rose-300 rounded"
                      aria-label="Remove file"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
