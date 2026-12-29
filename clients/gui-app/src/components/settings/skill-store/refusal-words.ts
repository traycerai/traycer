import { readErrorMessage } from "@/lib/read-error-message";
import { reportedSaveFailure } from "@/lib/environment/settings-save-follow";

/** What failed and why, as a window shows it over its buttons; null where nobody is left to tell. */
export function refusalWords(error: Error, said: string): string | null {
  const reported = reportedSaveFailure(error, said);
  if (reported === null) return null;
  const cause = readErrorMessage(reported);
  return cause === null || cause === said ? said : `${said} ${cause}`;
}
