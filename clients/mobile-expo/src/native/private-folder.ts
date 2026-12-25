import { Directory, Paths } from "expo-file-system";

const root = new Directory(Paths.document, "..", "Library", "Traycer");

/**
 * A folder for this app's own files. `Documents` is for what the person saves:
 * the Files app shows it, and lets them delete anything in it. A folder of the
 * same name that an earlier build left there moves here with its contents.
 */
export function privateFolder(name: string): Directory {
  const folder = new Directory(root, name);
  const exposed = new Directory(Paths.document, name);
  if (exposed.exists && !folder.exists) {
    root.create({ intermediates: true, idempotent: true });
    exposed.moveSync(folder);
  }
  return folder;
}
