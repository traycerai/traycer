/** Least recently used first out, bounded by the characters it was made from. */
export class TextCache<Value> {
  private readonly entries = new Map<string, { value: Value; size: number }>();
  private size = 0;

  constructor(private readonly budget: number) {}

  get(key: string): Value | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  set(key: string, value: Value) {
    const size = key.length + 64;
    const known = this.entries.get(key);
    if (known) {
      this.entries.delete(key);
      this.size -= known.size;
    }
    if (size > this.budget) return;
    this.entries.set(key, { value, size });
    this.size += size;
    for (const [oldest, entry] of this.entries) {
      if (this.size <= this.budget) break;
      this.entries.delete(oldest);
      this.size -= entry.size;
    }
  }

  clear() {
    this.entries.clear();
    this.size = 0;
  }
}
