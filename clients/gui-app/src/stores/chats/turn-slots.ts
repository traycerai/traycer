// Between structural frames only one value changes. Copy the path to
// that value, leaving every earlier picture intact without keeping a
// chain of deltas or retaining the old body in the new picture.
export type Slots<T> =
  | { readonly value: T }
  | { readonly mid: number; readonly left: Slots<T>; readonly right: Slots<T> };

export function build<T>(slots: T[], start: number, end: number): Slots<T> {
  if (end - start === 1) return { value: slots[start] };
  const mid = Math.floor((start + end) / 2);
  return { mid, left: build(slots, start, mid), right: build(slots, mid, end) };
}

export function at<T>(node: Slots<T>, index: number): T {
  while ("mid" in node) node = index < node.mid ? node.left : node.right;
  return node.value;
}

export function replace<T>(node: Slots<T>, index: number, value: T): Slots<T> {
  if (!("mid" in node)) return { value };
  return index < node.mid
    ? { ...node, left: replace(node.left, index, value) }
    : { ...node, right: replace(node.right, index, value) };
}

export function* ordered<T>(node: Slots<T> | null): MapIterator<T> {
  if (!node) return;
  if ("mid" in node) {
    yield* ordered(node.left);
    yield* ordered(node.right);
  } else yield node.value;
}

export class TurnMap<T> implements ReadonlyMap<string, T> {
  private constructor(
    private readonly indices: ReadonlyMap<string, number>,
    private readonly slots: Slots<T> | null,
  ) {}

  static snapshot<T>(source: ReadonlyMap<string, T>): TurnMap<T> {
    const indices = new Map<string, number>();
    const values: T[] = [];
    for (const [key, value] of source) {
      indices.set(key, values.length);
      values.push(value);
    }
    return new TurnMap(
      indices,
      values.length ? build(values, 0, values.length) : null,
    );
  }

  with(key: string, value: T): TurnMap<T> {
    const index = this.indices.get(key);
    if (index === undefined || !this.slots) throw new Error("Unknown turn");
    return new TurnMap(this.indices, replace(this.slots, index, value));
  }

  get size() {
    return this.indices.size;
  }
  keys() {
    return this.indices.keys();
  }
  has(key: string) {
    return this.indices.has(key);
  }
  get(key: string) {
    const index = this.indices.get(key);
    return index === undefined || !this.slots
      ? undefined
      : at(this.slots, index);
  }
  values() {
    return ordered(this.slots);
  }
  *entries(): MapIterator<[string, T]> {
    const values = this.values();
    for (const key of this.keys()) {
      const next = values.next();
      if (next.done) throw new Error("Missing turn slot");
      yield [key, next.value];
    }
  }
  [Symbol.iterator]() {
    return this.entries();
  }
  readonly forEach: ReadonlyMap<string, T>["forEach"] = (callback, thisArg) => {
    for (const [key, value] of this) callback.call(thisArg, value, key, this);
  };
}

// Expose the window's existing readonly array API, including indexed
// reads by renderers that skip intermediate paints. Share only the dense
// shape across snapshots. No earlier record lives in that shape.
export class RecordColumn<T> {
  readonly records: readonly T[];
  private constructor(
    private readonly shape: T[],
    private readonly slots: Slots<T> | null,
  ) {
    this.records = slots
      ? new Proxy(shape, {
          get(target, key, receiver): unknown {
            if (
              typeof key === "string" &&
              Object.hasOwn(target, key) &&
              key !== "length"
            )
              return at(slots, Number(key));
            return Reflect.get(target, key, receiver);
          },
          getOwnPropertyDescriptor(target, key) {
            const descriptor = Reflect.getOwnPropertyDescriptor(target, key);
            if (descriptor && key !== "length")
              descriptor.value = at(slots, Number(key));
            return descriptor;
          },
          set: () => false,
          deleteProperty: () => false,
          defineProperty: () => false,
        })
      : [];
  }

  static from<T>(values: T[]) {
    return new RecordColumn<T>(
      Array.from<T>({ length: values.length }),
      values.length ? build(values, 0, values.length) : null,
    );
  }

  with(index: number, value: T) {
    if (!this.slots) throw new Error("Empty transcript column");
    return new RecordColumn(this.shape, replace(this.slots, index, value));
  }
}
