/**
 * A browser told to block this site's storage: reading `localStorage`,
 * `sessionStorage` or `indexedDB` throws, the property itself included.
 * Returns the undo.
 */
export function blockSiteStorage(): () => void {
  const undo = (["localStorage", "sessionStorage", "indexedDB"] as const).map(
    (name) => {
      const original = Object.getOwnPropertyDescriptor(globalThis, name);
      Object.defineProperty(globalThis, name, {
        configurable: true,
        get: () => {
          throw new DOMException("Access is denied", "SecurityError");
        },
      });
      return () => {
        if (original === undefined) Reflect.deleteProperty(globalThis, name);
        else Object.defineProperty(globalThis, name, original);
      };
    },
  );
  return () => undo.forEach((restore) => restore());
}
