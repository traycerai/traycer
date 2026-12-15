import { useMemo, useState, type MouseEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { useSecretRequestEnvironmentCapabilitiesQuery } from "@/hooks/sandboxes/use-secret-request-environment-capabilities-query";
import { SecretRequestAllowedDomainsPanel } from "@/components/notifications/secret-request-allowed-domains-panel";
import { SecretRequestDestinationLimitFields } from "@/components/notifications/secret-request-destination-limit-fields";
import {
  describePreviewSecretDomainReach,
  destinationHostPattern,
} from "@/lib/sandboxes/secret-request-environment-reach";
import {
  validateSingleSecretDomainPattern,
  toggleSecretDomainPatternSubdomains,
} from "@/lib/sandboxes/secret-domain-patterns";
import { environmentDisplayLabel } from "@/lib/sandboxes/secret-request-grant-copy";

function stopRowActivation(event: MouseEvent<HTMLElement>): void {
  event.stopPropagation();
}

export function SecretRequestCreateEnvironmentFields(props: {
  readonly environmentId: string;
  readonly environmentKind: "personal" | "team";
  readonly teamName: string | null;
  readonly destinationLabel: string | null;
  readonly limitEnabled: boolean;
  readonly includeSubdomains: boolean;
  readonly busy: boolean;
  readonly onLimitEnabledChange: (enabled: boolean) => void;
  readonly onIncludeSubdomainsChange: (enabled: boolean) => void;
}): ReactNode {
  const [showAllowed, setShowAllowed] = useState(false);
  const capsQuery = useSecretRequestEnvironmentCapabilitiesQuery(
    props.environmentId,
  );
  const environmentLabel = environmentDisplayLabel({
    environmentKind: props.environmentKind,
    teamName: props.teamName,
  });
  const limitHost = props.destinationLabel ?? "this destination";
  const basePattern = destinationHostPattern(props.destinationLabel);
  const limitPattern = limitPatternOf(basePattern, props.includeSubdomains);
  const limitValidation =
    limitPattern === null
      ? null
      : validateSingleSecretDomainPattern(limitPattern);

  const reachPreview = useMemo(() => {
    return describePreviewSecretDomainReach({
      patterns:
        props.limitEnabled && limitValidation?.kind === "valid"
          ? [limitValidation.parsed.canonical]
          : [],
      environmentLabel,
      networkPolicy: capsQuery.data?.networkPolicy ?? null,
      capabilitiesLoaded: capsQuery.isSuccess,
    });
  }, [
    capsQuery.data?.networkPolicy,
    capsQuery.isSuccess,
    environmentLabel,
    limitValidation,
    props.limitEnabled,
  ]);

  const canToggleLimit = basePattern !== null;

  return (
    <div
      className="flex flex-col gap-2"
      data-testid="secret-grant-request-create-environment-fields"
    >
      <SecretRequestDestinationLimitFields
        canToggleLimit={canToggleLimit}
        limitEnabled={props.limitEnabled}
        limitHost={limitHost}
        limitValidation={limitValidation}
        includeSubdomains={props.includeSubdomains}
        busy={props.busy}
        onLimitEnabledChange={props.onLimitEnabledChange}
        onIncludeSubdomainsChange={props.onIncludeSubdomainsChange}
      />
      <p
        className="text-ui-xs text-muted-foreground"
        data-testid="secret-grant-request-domain-reach-preview"
      >
        {reachPreview}
      </p>
      {capsQuery.isError ? (
        <div>
          <Button
            type="button"
            variant="link"
            size="inline-xs"
            disabled={props.busy || capsQuery.isFetching}
            data-testid="secret-grant-request-capabilities-retry"
            onClick={(event) => {
              stopRowActivation(event);
              void capsQuery.refetch();
            }}
          >
            Retry loading the network policy
          </Button>
        </div>
      ) : null}
      <div>
        <Button
          type="button"
          variant="link"
          size="inline-xs"
          disabled={props.busy || capsQuery.isFetching}
          data-testid="secret-grant-request-view-allowed-domains"
          onClick={(event) => {
            stopRowActivation(event);
            setShowAllowed((open) => !open);
          }}
        >
          View allowed domains
        </Button>
      </div>
      {showAllowed ? (
        <SecretRequestAllowedDomainsPanel
          environmentLabel={environmentLabel}
          capsLoaded={capsQuery.isSuccess}
          isLoading={capsQuery.isFetching}
          allowList={capsQuery.data?.networkPolicy?.allow ?? null}
          policyMode={capsQuery.data?.networkPolicy?.mode ?? null}
        />
      ) : null}
    </div>
  );
}

function limitPatternOf(
  basePattern: string | null,
  includeSubdomains: boolean,
): string | null {
  if (basePattern === null) return null;
  if (!includeSubdomains) return basePattern;
  return toggleSecretDomainPatternSubdomains(basePattern, true);
}
