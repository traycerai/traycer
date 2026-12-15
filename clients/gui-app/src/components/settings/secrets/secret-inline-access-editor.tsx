import { useId, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { SecretInlineAccessEditorEditable } from "@/components/settings/secrets/secret-inline-access-editor-editable";
import type { SecretInlineAccessEditorProps } from "@/components/settings/secrets/secret-inline-access-editor-props";
import {
  SECRET_FIXED_ACCESS_READONLY_LINE,
  SECRET_SCOPED_ACCESS_UNSUPPORTED_LINE,
} from "@/lib/sandboxes/secrets-page-copy";

export type { SecretInlineAccessEditorProps } from "@/components/settings/secrets/secret-inline-access-editor-props";

function ReadOnlyAccessBody(props: {
  readonly headingId: string;
  readonly secretName: string;
  readonly message: string;
  readonly destinations: readonly string[];
  readonly onCancel: () => void;
}): ReactNode {
  return (
    <section
      aria-labelledby={props.headingId}
      className="flex flex-col gap-3 pb-1"
      data-testid="secret-access-editor"
    >
      <h3 id={props.headingId} className="sr-only">
        Manage access to {props.secretName}
      </h3>
      {props.destinations.length > 0 ? (
        <p className="text-ui-xs text-muted-foreground">
          Destinations:{" "}
          <span className="font-mono text-foreground">
            {props.destinations.join(", ")}
          </span>
        </p>
      ) : null}
      <p
        className="text-ui-xs text-muted-foreground"
        data-testid="secret-access-readonly-note"
      >
        {props.message}
      </p>
      <div className="flex justify-end">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={props.onCancel}
          data-testid="secret-access-cancel"
        >
          Close
        </Button>
      </div>
    </section>
  );
}

export function SecretInlineAccessEditor(
  props: SecretInlineAccessEditorProps,
): ReactNode {
  const headingId = `${useId()}-heading`;

  const canEditPatterns =
    props.canManageScopedAccess || props.environmentDomainLimits;
  if (!canEditPatterns) {
    return (
      <ReadOnlyAccessBody
        headingId={headingId}
        secretName={props.secretName}
        message={SECRET_SCOPED_ACCESS_UNSUPPORTED_LINE}
        destinations={
          props.savedPatterns.length > 0
            ? props.savedPatterns
            : props.fixedDestinations
        }
        onCancel={props.onCancel}
      />
    );
  }

  if (props.accessMode === "fixed" || !props.editable) {
    return (
      <ReadOnlyAccessBody
        headingId={headingId}
        secretName={props.secretName}
        message={SECRET_FIXED_ACCESS_READONLY_LINE}
        destinations={props.fixedDestinations}
        onCancel={props.onCancel}
      />
    );
  }

  return <SecretInlineAccessEditorEditable headingId={headingId} {...props} />;
}
