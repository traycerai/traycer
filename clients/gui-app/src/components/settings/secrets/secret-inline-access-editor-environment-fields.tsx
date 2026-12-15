import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  environmentRestrictionHint,
  type SecretInlineAccessEnvironmentContext,
} from "@/components/settings/secrets/secret-inline-access-editor-environment.model";
import { describePreviewSecretDomainReach } from "@/lib/sandboxes/secret-domain-reach";
import { secretEnvironmentWidenDisclosureLine } from "@/lib/sandboxes/secrets-page-copy";

function AllowedDomainsBody(props: {
  readonly environmentLabel: string;
  readonly capabilitiesLoaded: boolean;
  readonly isLoadingAccess: boolean;
  readonly allowList: readonly string[] | null;
  readonly policyMode: "warn" | "enforce" | null;
}): ReactNode {
  if (props.isLoadingAccess && !props.capabilitiesLoaded) {
    return (
      <p className="text-ui-xs text-muted-foreground">
        Loading this environment&apos;s network policy…
      </p>
    );
  }
  if (!props.capabilitiesLoaded || props.allowList === null) {
    return (
      <p
        className="text-ui-xs text-muted-foreground"
        data-testid="secret-access-allowed-domains-unavailable"
      >
        This environment&apos;s network policy is unavailable right now.
      </p>
    );
  }
  if (props.allowList.length === 0) {
    return (
      <p className="text-ui-xs text-muted-foreground">
        {props.environmentLabel} has no published permitted destinations to
        show.
      </p>
    );
  }
  return (
    <>
      <p className="font-semibold text-foreground">
        {props.environmentLabel} · Network policy
      </p>
      <p className="pt-1">
        These are the domains this environment can reach. A limit on a key can
        only narrow this list.
      </p>
      {props.policyMode === "warn" ? (
        <p className="pt-1">
          Warn mode: this list is not exhaustive. Other destinations may still
          be permitted.
        </p>
      ) : null}
      <ul className="mt-2 flex max-h-40 flex-col gap-0.5 overflow-y-auto font-mono text-foreground">
        {props.allowList.map((entry) => (
          <li key={entry}>{entry}</li>
        ))}
      </ul>
    </>
  );
}

export function EnvironmentAccessPolicyFields(props: {
  readonly environment: SecretInlineAccessEnvironmentContext;
  readonly draftPatterns: readonly string[];
  readonly isLoadingAccess: boolean;
  readonly disabled: boolean;
}): ReactNode {
  const [showAllowed, setShowAllowed] = useState(false);
  const reachSummary = describePreviewSecretDomainReach({
    patterns: props.draftPatterns,
    environmentLabel: props.environment.environmentLabel,
    networkPolicy: props.environment.networkPolicy,
    capabilitiesLoaded: props.environment.capabilitiesLoaded,
  });
  const allowList = props.environment.networkPolicy?.allow ?? null;
  const policyMode = props.environment.networkPolicy?.mode ?? null;

  return (
    <div className="flex flex-col gap-2.5">
      <p
        className="text-ui-xs text-muted-foreground"
        data-testid="secret-access-restriction-hint"
      >
        {environmentRestrictionHint(props.environment.environmentLabel)}
      </p>
      <div data-testid="secret-access-view-allowed-domains">
        <Button
          type="button"
          variant="link"
          size="inline-xs"
          disabled={props.disabled}
          onClick={() => setShowAllowed((open) => !open)}
        >
          View allowed domains
        </Button>
        {showAllowed ? (
          <div
            className="mt-2 rounded-md bg-foreground/6 px-2.5 py-2 text-ui-xs text-muted-foreground"
            data-testid="secret-access-allowed-domains-body"
          >
            <AllowedDomainsBody
              environmentLabel={props.environment.environmentLabel}
              capabilitiesLoaded={props.environment.capabilitiesLoaded}
              isLoadingAccess={props.isLoadingAccess}
              allowList={allowList}
              policyMode={policyMode}
            />
          </div>
        ) : null}
      </div>
      <p
        className="text-ui-xs text-muted-foreground"
        data-testid="secret-access-environment-scope"
      >
        {reachSummary}
      </p>
    </div>
  );
}

export function EnvironmentAccessWidenPanel(props: {
  readonly configurationName: string;
  readonly disabled: boolean;
  readonly onConfirm: () => void;
}): ReactNode {
  return (
    <div
      className="flex flex-col gap-2 rounded-md border border-border/60 bg-muted/20 px-3 py-2"
      data-testid="secret-access-widen-disclosure"
    >
      <p className="text-ui-xs text-muted-foreground">
        {secretEnvironmentWidenDisclosureLine(props.configurationName)}
      </p>
      <div className="flex justify-end">
        <Button
          type="button"
          variant="default"
          size="sm"
          disabled={props.disabled}
          onClick={props.onConfirm}
          data-testid="secret-access-widen-confirm"
        >
          Widen access
        </Button>
      </div>
    </div>
  );
}
