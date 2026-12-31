import type { ReactNode } from "react";
import { CircleAlert, Info } from "lucide-react";
import { cn } from "@/lib/utils";

/** One message of the strip under the host header: what it says, then its verb. */
export function HostNoticeBox(props: {
  readonly tone: "note" | "failure";
  readonly testId: string;
  /** False where the message says its own role, or none. */
  readonly alert: boolean;
  readonly action: ReactNode;
  readonly children: ReactNode;
}): ReactNode {
  const failure = props.tone === "failure";
  const Icon = failure ? CircleAlert : Info;
  return (
    <div
      role={props.alert ? "alert" : undefined}
      className={cn(
        "flex items-start gap-2 rounded-md border px-3 py-1.5 text-ui-sm",
        failure
          ? "border-destructive/30 bg-destructive/10"
          : "border-border/60 bg-foreground/3 text-muted-foreground",
      )}
      data-testid={props.testId}
    >
      <Icon
        className={cn(
          "mt-1.5 size-3.5 shrink-0",
          failure && "text-destructive",
        )}
        aria-hidden
      />
      {/* As tall as a button, so one line sits level with the verb. */}
      <div className="min-w-0 flex-1 py-1 wrap-anywhere">{props.children}</div>
      {props.action}
    </div>
  );
}
