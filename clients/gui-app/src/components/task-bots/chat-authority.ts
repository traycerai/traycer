/** Compare only complete authorities; legacy rows may omit either field. */
export function knownChatAuthorityMismatch(
  left: { readonly hostId: string | null; readonly userId: string | null },
  right: { readonly hostId: string | null; readonly userId: string | null },
): boolean {
  return (
    left.hostId !== null &&
    left.userId !== null &&
    right.hostId !== null &&
    right.userId !== null &&
    (left.hostId !== right.hostId || left.userId !== right.userId)
  );
}
