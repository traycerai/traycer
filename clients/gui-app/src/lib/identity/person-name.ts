const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Display name only: rejects blank strings and raw email addresses. */
export function displayPersonName(
  value: string | null | undefined,
): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || EMAIL_PATTERN.test(trimmed)) return null;
  return trimmed;
}
