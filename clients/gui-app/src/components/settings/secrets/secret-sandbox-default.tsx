import type { ReactNode } from "react";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";

/**
 * A saved secret's "Every sandbox gets it", the same switch the add dialog
 * has. While a change is on its way the switch shows the value being set.
 */
export function SecretSandboxDefault(props: {
  readonly secretId: string;
  readonly on: boolean;
  readonly pending: boolean;
  readonly error: string | null;
  readonly onChange: (next: boolean) => void;
}): ReactNode {
  const id = `secret-${props.secretId}-sandboxes-by-default`;
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2 text-ui-sm">
        <Switch
          id={id}
          checked={props.on}
          disabled={props.pending}
          onCheckedChange={props.onChange}
          data-testid="secret-row-sandboxes-by-default"
        />
        <Label htmlFor={id}>Every sandbox gets it</Label>
      </div>
      {props.error === null ? null : (
        <p
          role="alert"
          className="max-w-[72ch] text-ui-xs text-warning-foreground"
        >
          {props.error}
        </p>
      )}
    </div>
  );
}
