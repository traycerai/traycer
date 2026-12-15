import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import type { MouseEvent, ReactNode } from "react";
import type { SecretDomainPatternValidation } from "@/lib/sandboxes/secret-domain-patterns";

function stopRowActivation(event: MouseEvent<HTMLElement>): void {
  event.stopPropagation();
}

export function SecretRequestDestinationLimitFields(props: {
  readonly canToggleLimit: boolean;
  readonly limitEnabled: boolean;
  readonly limitHost: string;
  readonly limitValidation: SecretDomainPatternValidation | null;
  readonly includeSubdomains: boolean;
  readonly busy: boolean;
  readonly onLimitEnabledChange: (enabled: boolean) => void;
  readonly onIncludeSubdomainsChange: (enabled: boolean) => void;
}): ReactNode {
  return (
    <>
      {props.canToggleLimit ? (
        <div className="flex items-center gap-2">
          <Checkbox
            id="secret-grant-request-limit-destination"
            checked={props.limitEnabled}
            disabled={props.busy}
            data-testid="secret-grant-request-limit-destination"
            onCheckedChange={(checked) =>
              props.onLimitEnabledChange(checked === true)
            }
            onClick={stopRowActivation}
          />
          <Label
            htmlFor="secret-grant-request-limit-destination"
            variant="option"
            size="xs"
          >
            Limit to {props.limitHost}
          </Label>
        </div>
      ) : null}
      {props.limitEnabled && props.limitValidation !== null ? (
        <SecretRequestLimitValidationDetails
          limitValidation={props.limitValidation}
          includeSubdomains={props.includeSubdomains}
          busy={props.busy}
          onIncludeSubdomainsChange={props.onIncludeSubdomainsChange}
        />
      ) : null}
    </>
  );
}

function SecretRequestLimitValidationDetails(props: {
  readonly limitValidation: SecretDomainPatternValidation;
  readonly includeSubdomains: boolean;
  readonly busy: boolean;
  readonly onIncludeSubdomainsChange: (enabled: boolean) => void;
}): ReactNode {
  if (props.limitValidation.kind === "invalid") {
    return (
      <p className="text-ui-xs text-destructive">
        {props.limitValidation.errorText}
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-1.5">
      {props.limitValidation.canToggleSubdomains ? (
        <div className="flex items-center gap-2">
          <Checkbox
            id="secret-grant-request-limit-subdomains"
            checked={props.includeSubdomains}
            disabled={props.busy}
            data-testid="secret-grant-request-limit-subdomains"
            onCheckedChange={(checked) =>
              props.onIncludeSubdomainsChange(checked === true)
            }
            onClick={stopRowActivation}
          />
          <Label
            htmlFor="secret-grant-request-limit-subdomains"
            variant="option"
            size="xs"
          >
            Include subdomains
          </Label>
        </div>
      ) : null}
      <p
        className="text-ui-xs text-muted-foreground"
        data-testid="secret-grant-request-limit-preview"
      >
        {props.limitValidation.previewText}
      </p>
    </div>
  );
}
