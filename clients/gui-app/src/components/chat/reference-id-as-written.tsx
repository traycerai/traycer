import type { ReactNode } from "react";

/** The token as the message wrote it: what a reference that names nothing draws. */
export function referenceIdAsWritten(
  referenceId: string,
  display: "text" | "code",
): ReactNode {
  if (display === "code") return <code>{referenceId}</code>;
  return <>{referenceId}</>;
}
