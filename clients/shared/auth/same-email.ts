/** An address as authn stores and compares it. */
function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Whether two addresses are one to the server. */
export function isSameEmail(a: string, b: string | null): boolean {
  return b !== null && normalizeEmail(a) === normalizeEmail(b);
}
