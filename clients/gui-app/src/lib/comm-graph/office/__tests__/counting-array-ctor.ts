/**
 * A typed-array constructor that counts how often it is constructed, and is
 * otherwise the constructor it stands in for.
 *
 * Count construction directly because fresh buffers can escape growth
 * counters. Forward all overloads and new.target while leaving statics
 * untouched. The instanceof check validates and narrows the Reflect.construct
 * result.
 */
export function countingArrayCtor<T extends object>(
  ctor: new (length: number) => T,
  onConstruct: () => void,
): new (length: number) => T {
  return new Proxy(ctor, {
    construct(target, argArray, newTarget) {
      onConstruct();
      const made: unknown = Reflect.construct(target, argArray, newTarget);
      if (!(made instanceof target)) {
        throw new TypeError("the counted constructor returned a stranger");
      }
      return made;
    },
  });
}
