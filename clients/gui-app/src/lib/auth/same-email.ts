/** Whether two addresses are one to the server, which ignores case. */
export function isSameEmail(a: string, b: string | null): boolean {
  return b !== null && a.toLowerCase() === b.toLowerCase();
}
