import type { ReactNode } from "react";
import { environmentNetworkPolicyAllowListNote } from "@/lib/sandboxes/secret-request-environment-reach";

export function SecretRequestAllowedDomainsPanel(props: {
  readonly environmentLabel: string;
  readonly capsLoaded: boolean;
  readonly isLoading: boolean;
  readonly allowList: readonly string[] | null;
  readonly policyMode: "warn" | "enforce" | null;
}): ReactNode {
  if (props.isLoading && !props.capsLoaded) {
    return (
      <p
        className="text-ui-xs text-muted-foreground"
        data-testid="secret-grant-request-allowed-domains-panel"
      >
        Loading this environment&apos;s network policy…
      </p>
    );
  }
  if (!props.capsLoaded || props.allowList === null) {
    return (
      <p
        className="text-ui-xs text-muted-foreground"
        data-testid="secret-grant-request-allowed-domains-panel"
      >
        This environment&apos;s network policy is unavailable right now.
      </p>
    );
  }
  if (props.allowList.length === 0) {
    return (
      <p
        className="text-ui-xs text-muted-foreground"
        data-testid="secret-grant-request-allowed-domains-panel"
      >
        {props.environmentLabel} has no published permitted destinations to
        show.
      </p>
    );
  }
  return (
    <div
      className="rounded-md bg-foreground/6 px-2.5 py-2 text-ui-xs text-muted-foreground"
      data-testid="secret-grant-request-allowed-domains-panel"
    >
      <p className="font-semibold text-foreground">
        {props.environmentLabel} · Network policy
      </p>
      <p className="pt-1">
        These are published destinations for this environment. A limit on a key
        can only narrow where it may be sent.
      </p>
      {props.policyMode !== null ? (
        <p className="pt-1">
          {environmentNetworkPolicyAllowListNote(props.policyMode)}
        </p>
      ) : null}
      <ul className="mt-2 flex max-h-40 flex-col gap-0.5 overflow-y-auto font-mono text-foreground">
        {props.allowList.map((entry) => (
          <li key={entry}>{entry}</li>
        ))}
      </ul>
    </div>
  );
}
