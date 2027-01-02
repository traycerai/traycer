import { ExternalLink } from "lucide-react";
import type { MouseEvent, ReactNode } from "react";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useSettingsDensity } from "@/providers/settings-density-context";

/**
 * One card of an Account page, its sides in line with the rows of a
 * `SettingsGroup`. On a narrow page its links wrap under.
 */
export function BillingCard(props: {
  readonly testId: string;
  /** The id of the card's own heading, when it has one. */
  readonly labelledBy: string | undefined;
  readonly children: ReactNode;
}): ReactNode {
  const compact = useSettingsDensity() === "compact";
  return (
    <section
      aria-labelledby={props.labelledBy}
      className={cn(
        "flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/60 bg-card/40 py-6",
        compact ? "px-4" : "px-5",
      )}
      data-testid={props.testId}
    >
      {props.children}
    </section>
  );
}

export function BillingCardLoading(props: {
  readonly testId: string;
  readonly children: string;
}): ReactNode {
  return (
    <BillingCard testId={props.testId} labelledBy={undefined}>
      <p
        role="status"
        className="flex items-center gap-2 text-ui-sm text-muted-foreground"
      >
        <MutedAgentSpinner />
        {props.children}
      </p>
    </BillingCard>
  );
}

/** Opens a page outside the app. */
export function BillingLink(props: {
  readonly label: string;
  readonly testId: string | undefined;
  /** `inline` in a line of text; `inline-xs` in a row of links. */
  readonly size: "inline" | "inline-xs";
  /** This link's page is being asked for. */
  readonly busy: boolean;
  readonly disabled: boolean;
  readonly onClick: (event: MouseEvent<HTMLButtonElement>) => void;
}): ReactNode {
  return (
    <Button
      type="button"
      variant="link"
      size={props.size}
      disabled={props.disabled}
      aria-busy={props.busy}
      onClick={props.onClick}
      data-testid={props.testId}
    >
      {props.label}
      {props.busy ? (
        <MutedAgentSpinner />
      ) : (
        <ExternalLink aria-hidden className="size-3" />
      )}
    </Button>
  );
}
