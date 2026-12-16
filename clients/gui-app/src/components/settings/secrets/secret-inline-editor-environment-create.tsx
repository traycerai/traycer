import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DomainPatternAddButton,
  DomainPatternFields,
} from "@/components/settings/secrets/secret-inline-access-editor-environment-fields";
import type { DomainPatternRowsDraft } from "@/components/settings/secrets/secret-inline-editor-environment-draft";
import { cn } from "@/lib/utils";

/**
 * Limit domains on Add: opening it drafts a first pattern row, closing it
 * drops every drafted row, so a saved key has limits only while it is open.
 */
export function SecretAddLimitDomainsToggle(props: {
  readonly patterns: DomainPatternRowsDraft;
  readonly disabled: boolean;
}): ReactNode {
  const open = props.patterns.rows.length > 0;
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="-ml-2.5"
      aria-expanded={open}
      disabled={props.disabled}
      onClick={() => {
        if (open) props.patterns.reset([]);
        else props.patterns.add();
      }}
      data-testid="secret-editor-limit-domains"
    >
      <ChevronRight
        className={cn(
          "size-3.5 transition-transform duration-150 motion-reduce:transition-none",
          open && "rotate-90",
        )}
        aria-hidden
      />
      Limit domains
    </Button>
  );
}

/** Add's drafted domain limits, while Limit domains is open. */
export function SecretAddDomainLimits(props: {
  readonly patterns: DomainPatternRowsDraft;
  readonly disabled: boolean;
}): ReactNode {
  if (props.patterns.rows.length === 0) return null;
  return (
    <div
      className="flex flex-col items-start gap-2"
      data-testid="secret-editor-environment-create"
    >
      <div className="w-full">
        <DomainPatternFields
          draft={props.patterns}
          disabled={props.disabled}
          markFirstForFocus={false}
        />
      </div>
      <DomainPatternAddButton
        draft={props.patterns}
        disabled={props.disabled}
      />
    </div>
  );
}
