import { SettingsSaveSignInEndedError } from "@/lib/environment/settings-save-follow";
import { toastFromHostError } from "@/lib/host-error-toast";
import { readErrorMessage } from "@/lib/read-error-message";
import { createReportIssueContext } from "@/lib/report-issue-context";
import { reportableErrorToast } from "@/lib/reportable-error-toast";

export function toastFromAuthError(error: unknown, fallback: string): void {
  // Its press's sign-in ended: said only where that press's notice shows.
  if (error instanceof SettingsSaveSignInEndedError) {
    toastFromHostError(error, fallback);
    return;
  }
  const message = readErrorMessage(error);
  reportableErrorToast(
    fallback,
    message === null ? undefined : { description: message },
    createReportIssueContext({
      title: "Authentication failed",
      message: null,
      code: null,
      source: "Authentication",
    }),
  );
}
