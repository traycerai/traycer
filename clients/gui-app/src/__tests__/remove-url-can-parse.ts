/**
 * Removes `URL.canParse` as on a WebView 119, which lacks it (Chrome 120).
 * Returns the function that puts it back. Under jsdom the function sits on a
 * constructor `URL` inherits from, so it is removed where it is defined.
 */
export function removeUrlCanParse(): () => void {
  let owner: object | null = URL;
  while (owner !== null && !Object.hasOwn(owner, "canParse")) {
    const parent: unknown = Object.getPrototypeOf(owner);
    owner =
      typeof parent === "function" || typeof parent === "object"
        ? parent
        : null;
  }
  if (owner === null) throw new Error("URL.canParse is absent");
  const holder = owner;
  const original = Object.getOwnPropertyDescriptor(holder, "canParse");
  if (original === undefined) throw new Error("URL.canParse is absent");
  if (!Reflect.deleteProperty(holder, "canParse"))
    throw new Error("URL.canParse cannot be removed");
  return () => {
    Object.defineProperty(holder, "canParse", original);
  };
}
