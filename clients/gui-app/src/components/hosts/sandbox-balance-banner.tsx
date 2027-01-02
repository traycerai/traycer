import type { ReactNode } from "react";
import { listedSandboxRows } from "@/lib/sandboxes/listed-sandbox-rows";
import { AlertTriangle } from "lucide-react";
import {
  useSandboxBalancePoll,
  useSandboxCostsObserver,
} from "@/hooks/sandboxes/use-refresh-sandbox-costs";
import { useBuyingOffer } from "@/hooks/buying/use-buying-offer";
import { useSandboxList } from "@/hooks/sandboxes/use-sandbox-list-query";
import { useSandboxRunwayWarning } from "@/hooks/sandboxes/use-sandbox-runway-warning";
import {
  formatRunway,
  type SandboxRunwayWarning,
} from "@/lib/sandboxes/sandbox-balance";
import { creditLine, type BuyingOffer } from "@/lib/buying/buying-offer";
import { cn } from "@/lib/utils";

/**
 * The two-hour and thirty-minute balance warnings in
 * the host list. Renders nothing while the balance covers more than two
 * hours or nothing is awake, and reads no cost at all for a user with no
 * sandboxes.
 *
 * It watches the row set whatever its size (`useSandboxCostsObserver`), so
 * the last sandbox disappearing still refreshes the cost view and the
 * balance after the card that showed it has unmounted.
 */
export function SandboxBalanceBanner(): ReactNode {
  useSandboxCostsObserver();
  const data = useSandboxList().data;
  const count =
    data === undefined || data === null ? 0 : listedSandboxRows(data).length;
  return count === 0 ? null : <LiveSandboxBalanceBanner />;
}

function LiveSandboxBalanceBanner(): ReactNode {
  useSandboxBalancePoll();
  const warning = useSandboxRunwayWarning();
  return <SandboxRunwayWarningLine warning={warning} />;
}

function runwaySentence(
  runway: string,
  critical: boolean,
  offer: BuyingOffer,
): string {
  if (!critical)
    return creditLine(
      `Credits cover about ${runway} at your sandboxes' current burn.`,
      "Add credits to keep them running.",
      offer,
    );
  const cause = `Credits run out in ${runway} at your sandboxes' current burn. Awake sandboxes freeze when they do`;
  return offer === "link"
    ? `${cause}; add credits to keep them running.`
    : creditLine(`${cause}.`, null, offer);
}

/** The warning itself, with no queries of its own. */
export function SandboxRunwayWarningLine(props: {
  readonly warning: SandboxRunwayWarning;
}): ReactNode {
  const { warning } = props;
  const offer = useBuyingOffer();
  if (warning.kind === "none") return null;
  const critical = warning.kind === "critical";
  return (
    <p
      role="status"
      data-testid="sandbox-balance-warning"
      data-level={warning.kind}
      className={cn(
        "flex items-start gap-1.5 rounded-md border px-2 py-1.5 text-ui-xs leading-snug",
        critical
          ? "border-destructive/30 bg-destructive/10 text-destructive"
          : "border-warning/30 bg-warning/10 text-warning-foreground",
      )}
    >
      <AlertTriangle className="mt-0.5 size-3 shrink-0" aria-hidden />
      <span>
        {runwaySentence(formatRunway(warning.runwayMinutes), critical, offer)}
      </span>
    </p>
  );
}
