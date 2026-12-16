import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import type { EnvironmentSecretsNetworkPolicyView } from "@/hooks/environment/team/use-environment-secret-access";
import {
  AllowedDomainsDisclosure,
  DomainPatternFields,
} from "@/components/settings/secrets/secret-inline-access-editor-environment-fields";
import type { DomainPatternRowsDraft } from "@/components/settings/secrets/secret-inline-editor-environment-draft";
import { secretDomainReachLine } from "@/lib/sandboxes/secrets-page-copy";

/** Add's audience and its optional domain limits; never a sandbox picker. */
export function SecretInlineEditorEnvironmentCreateSection(props: {
  readonly environmentLabel: string;
  readonly networkPolicy: EnvironmentSecretsNetworkPolicyView | null;
  readonly patterns: DomainPatternRowsDraft;
  readonly disabled: boolean;
}): ReactNode {
  const limited = props.patterns.rows.length > 0;
  return (
    <div
      className="flex flex-col gap-2 rounded-lg border border-border/40 bg-foreground/3 px-3 py-2.5"
      data-testid="secret-editor-environment-create"
    >
      <p
        className="text-ui-xs text-muted-foreground"
        data-testid="secret-editor-audience"
      >
        All current and future sandboxes in {props.environmentLabel} can use
        this secret. {secretDomainReachLine(limited, props.environmentLabel)}
      </p>
      <AllowedDomainsDisclosure
        environmentLabel={props.environmentLabel}
        networkPolicy={props.networkPolicy}
        disabled={props.disabled}
      />
      {limited ? (
        <DomainPatternFields
          draft={props.patterns}
          disabled={props.disabled}
          trailing={
            <Button
              type="button"
              variant="link"
              size="inline-xs"
              disabled={props.disabled}
              onClick={() => props.patterns.reset([])}
              data-testid="secret-editor-remove-limits"
            >
              Remove limits
            </Button>
          }
        />
      ) : (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="self-start"
          disabled={props.disabled}
          onClick={props.patterns.add}
          data-testid="secret-editor-limit-domains"
        >
          Limit domains
        </Button>
      )}
    </div>
  );
}
