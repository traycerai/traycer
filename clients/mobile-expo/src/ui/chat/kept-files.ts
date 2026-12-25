import { File } from "expo-file-system";

/**
 * Files of the cache folder that may be needed again, oldest use first out.
 * The system may empty that folder at any time, so each is looked up on disk.
 */
export class KeptFiles {
  private readonly entries = new Map<string, { uri: string; bytes: number }>();
  private bytes = 0;

  constructor(private readonly budget: number) {}

  get(key: string): string | null {
    const entry = this.entries.get(key);
    if (entry === undefined) return null;
    this.entries.delete(key);
    if (!new File(entry.uri).exists) {
      this.bytes -= entry.bytes;
      return null;
    }
    this.entries.set(key, entry);
    return entry.uri;
  }

  keep(key: string, uri: string, bytes: number) {
    this.bytes += bytes - (this.entries.get(key)?.bytes ?? 0);
    this.entries.delete(key);
    this.entries.set(key, { uri, bytes });
    for (const [oldest, entry] of this.entries) {
      if (this.bytes <= this.budget || oldest === key) return;
      this.entries.delete(oldest);
      this.bytes -= entry.bytes;
      // Each stored file has a folder of its own.
      const { exists, parentDirectory } = new File(entry.uri);
      if (exists) parentDirectory.delete();
    }
  }
}
