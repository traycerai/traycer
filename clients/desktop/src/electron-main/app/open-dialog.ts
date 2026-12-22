import {
  app,
  dialog,
  type BrowserWindow,
  type OpenDialogOptions,
  type OpenDialogReturnValue,
} from "electron";
import { stat } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { createJsonFileStore, type JsonFileStore } from "./json-file-store";

type Picker = "workspace" | "program" | "login";
type Folders = Partial<Record<Picker, string>>;

let store: JsonFileStore<Folders> | undefined;
let folders: Promise<Folders> | undefined;

function parseFolders(value: unknown): Folders {
  const result: Folders = {};
  if (value !== null && typeof value === "object") {
    for (const kind of ["workspace", "program", "login"] as const) {
      const folder = Reflect.get(value, kind);
      if (typeof folder === "string" && isAbsolute(folder))
        result[kind] = folder;
    }
  }
  return result;
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

// Electron opens every picker in Downloads unless it is given a folder, and it
// reads a folder that no longer exists as a file name. Remember only the
// containing directory, never the name of a selected login export.
export async function showOpenDialog(
  kind: Picker,
  parent: BrowserWindow | undefined,
  options: OpenDialogOptions,
): Promise<OpenDialogReturnValue> {
  store ??= createJsonFileStore(
    join(app.getPath("userData"), "picker-folders.json"),
    {},
    parseFolders,
  );
  const previous = await (folders ??= store.load());
  const remembered = previous[kind];
  const defaultPath =
    remembered !== undefined && (await isDirectory(remembered))
      ? remembered
      : app.getPath(kind === "login" ? "downloads" : "home");
  const settings = { ...options, defaultPath };
  const result =
    parent === undefined
      ? await dialog.showOpenDialog(settings)
      : await dialog.showOpenDialog(parent, settings);
  const first = result.filePaths[0];
  if (!result.canceled && first !== undefined) {
    previous[kind] = dirname(first);
    await store.save({ ...previous });
  }
  return result;
}
