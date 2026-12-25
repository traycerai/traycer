/**
 * Replaces Expo SQLite's own `pathUtils`, whose default folder is inside
 * `Documents`. `localStorage` and the key-value store cannot name another one.
 */
import { privateFolder } from "../private-folder";

export function createDatabasePath(
  name: string,
  directory: string | undefined,
): string {
  if (name === ":memory:") return name;
  const folder = directory ?? privateFolder("SQLite").uri;
  return `${folder.replace(/\/+$/, "")}/${name.replace(/^\/+/, "")}`;
}

export function basename(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}
