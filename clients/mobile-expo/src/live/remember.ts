/** Keeps the last result while every argument is the same object. */
export function remember<Args extends readonly unknown[], Result>(
  make: (...args: Args) => Result,
): (...args: Args) => Result {
  let last: { readonly args: Args; readonly result: Result } | null = null;
  return (...args) => {
    if (last !== null && last.args.every((arg, i) => Object.is(arg, args[i])))
      return last.result;
    const result = make(...args);
    last = { args, result };
    return result;
  };
}

export function sameFields<T extends object>(a: T, b: T): boolean {
  const entries = Object.entries(a);
  const others = new Map(Object.entries(b));
  return (
    entries.length === others.size &&
    entries.every(([key, value]) => Object.is(value, others.get(key)))
  );
}
