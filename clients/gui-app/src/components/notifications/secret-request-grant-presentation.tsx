import type { ReactNode } from "react";
import { Globe, KeyRound } from "lucide-react";
import { sandboxShortLabel } from "@/lib/sandboxes/secret-request-grant-copy";

export function SecretRequestGrantScope(props: {
  readonly secretName: string;
  readonly destinationLabel: string | null;
}): ReactNode {
  const destination = props.destinationLabel ?? "this destination";
  return (
    <div
      data-testid="secret-grant-request-grant-scope"
      className="flex flex-col gap-1 text-ui-xs text-muted-foreground"
    >
      <p className="flex min-w-0 items-center gap-1.5 break-words">
        <KeyRound
          aria-hidden
          className="size-3.5 shrink-0 text-foreground/70"
        />
        <code className="font-mono text-foreground">{props.secretName}</code>
      </p>
      <p className="flex min-w-0 items-center gap-1.5 break-words">
        <Globe aria-hidden className="size-3.5 shrink-0 text-foreground/70" />
        <span className="text-foreground">{destination}</span>
      </p>
    </div>
  );
}

export function SecretRequestLinkedLifetimeLine(props: {
  readonly sandboxLabel: string | null;
}): ReactNode {
  const sandbox = sandboxShortLabel(props.sandboxLabel);
  return (
    <p className="text-ui-xs text-muted-foreground">
      <span className="font-semibold text-foreground">{sandbox}</span> gets the{" "}
      <span className="font-semibold text-foreground">
        full permissions of this key
      </span>{" "}
      until you revoke access or the sandbox ends.
    </p>
  );
}

export function SecretRequestChooserLifetimeLine(props: {
  readonly sandboxLabel: string | null;
  readonly destinationLabel: string | null;
}): ReactNode {
  const sandbox = sandboxShortLabel(props.sandboxLabel);
  const destination = props.destinationLabel ?? "this destination";
  return (
    <p className="text-ui-xs text-muted-foreground">
      This lets <span className="font-semibold text-foreground">{sandbox}</span>{" "}
      use the secret with{" "}
      <span className="font-semibold text-foreground">{destination}</span> until
      you revoke access or the sandbox ends.
    </p>
  );
}
