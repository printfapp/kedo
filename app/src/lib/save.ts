// Saving a text file: a native "Save as" dialog in the desktop app (Tauri),
// a browser download on the web.
import { isTauri } from "@tauri-apps/api/core";

/** Returns false when the user cancelled the desktop save dialog. */
export async function saveText(name: string, body: string, type: string): Promise<boolean> {
  // Excel reads a CSV without a byte-order mark in the system's legacy encoding, so
  // Chinese (any non-ASCII) text comes out garbled; with the UTF-8 BOM it opens right.
  // Google Sheets, Numbers and LibreOffice ignore it.
  const text = type === "text/csv" && !body.startsWith("\uFEFF") ? `\uFEFF${body}` : body;
  if (isTauri()) {
    const [{ save }, { writeTextFile }] = await Promise.all([
      import("@tauri-apps/plugin-dialog"),
      import("@tauri-apps/plugin-fs"),
    ]);
    const ext = name.split(".").pop() ?? "";
    const path = await save({
      defaultPath: name,
      filters: ext ? [{ name: ext.toUpperCase(), extensions: [ext] }] : [],
    });
    if (!path) return false;
    await writeTextFile(path, text);
    return true;
  }
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}
