import { useEffect, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { appLogger } from "@/lib/logger";
import { captureReportIssueError } from "@/lib/report-issue-error-capture";

/** The failures already reported: the view that shows one can mount again. */
const reported = new WeakSet<object>();

/** Drawn by a `deferredView` in place of the code that failed to load. */
export function DeferredViewFailure(props: {
  readonly name: string;
  readonly failure: { readonly error: unknown };
  readonly onRetry: () => void;
}): ReactNode {
  const { name, failure, onRetry } = props;
  // Reported as an error boundary would report it: once for each failure.
  useEffect(() => {
    if (reported.has(failure)) return;
    reported.add(failure);
    const { error } = failure;
    captureReportIssueError({
      error,
      componentStack: null,
      errorCode: null,
      sourceAction: `Load ${name}`,
    });
    appLogger.errorSummary("[deferred-view] load failed", { name }, error);
  }, [name, failure]);
  return (
    <div
      role="alert"
      className="flex h-full min-h-40 w-full flex-col items-center justify-center gap-3 p-6 text-center"
    >
      <p className="text-ui font-medium text-foreground">
        {name} couldn't load.
      </p>
      <Button type="button" variant="outline" size="sm" onClick={onRetry}>
        Try again
      </Button>
    </div>
  );
}
