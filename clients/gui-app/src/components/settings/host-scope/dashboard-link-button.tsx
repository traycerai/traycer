import type { ReactNode } from "react";
import { ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  useBuyingOffer,
  useOpenBillingPage,
} from "@/hooks/buying/use-buying-offer";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";

/**
 * Opens the dashboard page where a team buys its plan or its seats, built from
 * the shell's sign-in origin. Nothing where there is no origin to name, or
 * where this app may not lead to a place to buy.
 */
export function DashboardLinkButton(props: {
  readonly page: (signInUrl: string) => string;
  readonly label: string;
  readonly testId: string;
}): ReactNode {
  const runnerHost = useRunnerHostOrNull();
  const offer = useBuyingOffer();
  const openBillingPage = useOpenBillingPage();
  if (offer !== "link" || !runnerHost?.signInUrl) return null;
  const url = props.page(runnerHost.signInUrl);
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      data-testid={props.testId}
      onClick={(event) => openBillingPage(url, event)}
    >
      <ExternalLink className="size-3.5 shrink-0" aria-hidden />
      {props.label}
    </Button>
  );
}
