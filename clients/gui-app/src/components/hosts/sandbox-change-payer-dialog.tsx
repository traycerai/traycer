import { useId, useState, type ReactNode } from "react";
import type { AccountContext } from "@traycer/protocol/common/schemas";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import {
  PatchDialogFrame,
  PatchForm,
  type SandboxDialogProps,
} from "@/components/hosts/sandbox-patch-dialog";
import { toastSandboxPatchOutcome } from "@/components/hosts/sandbox-confirm-model";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { useSandboxPatch } from "@/hooks/sandboxes/use-sandbox-patch-mutation";
import {
  creditsOfAccount,
  sandboxPayerAccount,
} from "@/lib/sandboxes/sandbox-payer";
import { sandboxPayerChangeable } from "@/lib/sandboxes/sandbox-row-lines";
import {
  STOP_TO_CHANGE_WHO_PAYS,
  changedPayerLine,
} from "@/lib/sandboxes/sandbox-strings";
import { useAuthStore } from "@/stores/auth/auth-store";

/** The radio's value for the person's own account; a team's is its id. */
const OWN_ACCOUNT = "own";

/**
 * Changes which account pays for one of the person's own sandboxes from now
 * on: theirs, or a team they are in. Nothing else about the sandbox changes.
 */
export function SandboxChangePayerDialog(props: SandboxDialogProps): ReactNode {
  const patch = useSandboxPatch(props.sandbox.id);
  return (
    <PatchDialogFrame
      {...props}
      title={`Change who pays for ${props.sandbox.displayName}`}
      testId="sandbox-change-payer"
      pending={patch.isPending}
    >
      <ChangePayerForm
        sandbox={props.sandbox}
        pending={patch.isPending}
        onCancel={() => props.onOpenChange(false)}
        onSave={(accountContext) => {
          patch.mutate(
            {
              displayName: null,
              idleMinutes: null,
              destroyAfterRestingMinutes: null,
              accountContext,
            },
            {
              onSuccess: (outcome) => {
                props.onOpenChange(false);
                toastSandboxPatchOutcome(outcome, props.sandbox.displayName);
              },
            },
          );
        }}
      />
    </PatchDialogFrame>
  );
}

function ChangePayerForm(props: {
  readonly sandbox: SandboxSummary;
  readonly pending: boolean;
  readonly onCancel: () => void;
  readonly onSave: (account: AccountContext) => void;
}): ReactNode {
  const { sandbox } = props;
  const teams = useAuthStore((state) => state.shareableTeams);
  const current = sandboxPayerAccount(sandbox);
  const currentCredits = creditsOfAccount(current, teams);
  const [picked, setPicked] = useState<AccountContext | null>(null);
  // A team the person has left is no choice, so their own account leads.
  const chosen =
    picked ?? (currentCredits === null ? { type: "PERSONAL" } : current);
  const chosenCredits = creditsOfAccount(chosen, teams);
  const changed = radioValueOf(chosen) !== radioValueOf(current);
  const asleep = sandboxPayerChangeable(sandbox.state);
  return (
    <PatchForm
      testId="sandbox-change-payer"
      pending={props.pending}
      saveDisabled={!changed || chosenCredits === null || !asleep}
      onCancel={props.onCancel}
      onSave={() => props.onSave(chosen)}
    >
      <RadioGroup
        aria-label="Who pays"
        value={radioValueOf(chosen)}
        onValueChange={(value) =>
          setPicked(
            value === OWN_ACCOUNT
              ? { type: "PERSONAL" }
              : { type: "TEAM", teamId: value },
          )
        }
        disabled={props.pending}
      >
        <PayerChoice value={OWN_ACCOUNT} label="Your own account" />
        {teams.map((team) => (
          <PayerChoice
            key={team.teamId}
            value={team.teamId}
            label={team.slug}
          />
        ))}
      </RadioGroup>
      {!changed || chosenCredits === null ? null : (
        <p
          className="text-ui-sm wrap-anywhere"
          data-testid="sandbox-change-payer-outcome"
        >
          {changedPayerLine(currentCredits, chosenCredits)}
        </p>
      )}
      {asleep ? null : (
        <p className="text-ui-xs text-muted-foreground">
          {STOP_TO_CHANGE_WHO_PAYS}
        </p>
      )}
    </PatchForm>
  );
}

function PayerChoice(props: {
  readonly value: string;
  readonly label: string;
}): ReactNode {
  const id = useId();
  return (
    <label
      htmlFor={id}
      className="flex cursor-pointer items-center gap-3 rounded-md border p-3 text-ui-sm has-[[data-state=checked]]:border-primary"
    >
      <RadioGroupItem id={id} value={props.value} aria-label={props.label} />
      <span className="min-w-0 wrap-anywhere">{props.label}</span>
    </label>
  );
}

function radioValueOf(account: AccountContext): string {
  return account.type === "PERSONAL" ? OWN_ACCOUNT : account.teamId;
}
