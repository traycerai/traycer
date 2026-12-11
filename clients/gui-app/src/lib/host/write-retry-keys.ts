const keysByWrite = new WeakMap<object, string>();

/** One identity per submission; replaying the same variables keeps its key. */
export function writeKeyForVariables(variables: object): string {
  const known = keysByWrite.get(variables);
  if (known !== undefined) return known;
  const key = crypto.randomUUID();
  keysByWrite.set(variables, key);
  return key;
}
