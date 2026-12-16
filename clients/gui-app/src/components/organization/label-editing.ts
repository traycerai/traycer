import type { LabelDefinition } from "@traycer/protocol/host/organization/schemas";
import type {
  OrganizationCommandAction,
  OrganizationContextValue,
} from "@/hooks/organization/organization-context";
import { sendOnPress, type WritePress } from "@/hooks/use-write-press";
import { SettingsSaveSignInEndedError } from "@/lib/environment/settings-save-follow";
import { toastFromHostError } from "@/lib/host-error-toast";
import { TAB_COLORS } from "@/stores/tabs/tab-groups";

/**
 * Names the system labels go by. Factory is the task's kind rather than a
 * catalog label, but the Labels menu lists it as a system label, so a label
 * of the person's own may not take its name either.
 */
const SYSTEM_LABEL_NAMES: ReadonlySet<string> = new Set([
  "imported",
  "automation",
  "factory",
]);

export const SYSTEM_LABEL_NAME_REFUSAL =
  "This name belongs to a system label. Choose another name.";

/**
 * Whether `name` gives a label a system label's name it did not have. A label
 * that already has one keeps it through a recolour: Factory was free until
 * the menu listed it as a system label. `currentName` is `null` for a new
 * label.
 */
export function refusesSystemLabelName(
  name: string,
  currentName: string | null,
): boolean {
  // Not locale-aware: in Turkish, "IMPORTED" would lower to "ımported".
  const normalized = name.trim().toLowerCase();
  return (
    SYSTEM_LABEL_NAMES.has(normalized) &&
    normalized !== currentName?.trim().toLowerCase()
  );
}

/** The longest name a label may have. */
export const LABEL_NAME_MAX_LENGTH = 80;

/** Blue first, as a new label has always started on Blue; Gray last. */
const NEW_LABEL_COLOR_ORDER = [...TAB_COLORS.slice(1), TAB_COLORS[0]].map(
  ({ value }) => value,
);

/** The first colour in the new-label order that none of `labels` uses yet. */
export function nextUnusedLabelColor(
  labels: readonly LabelDefinition[],
): string {
  const used = new Set(labels.map((label) => label.color?.toLowerCase()));
  return (
    NEW_LABEL_COLOR_ORDER.find((color) => !used.has(color)) ??
    NEW_LABEL_COLOR_ORDER[0]
  );
}

/**
 * Sends a label edit only on the sign-in the person pressed on, so a new
 * label and its attach both go out on that account or not at all.
 */
export function sendLabelCommandOnPress(
  organization: OrganizationContextValue,
  write: WritePress,
  action: OrganizationCommandAction,
): Promise<void> {
  let started = false;
  return sendOnPress(write, "organization.command", null, () => {
    started = true;
    return organization.command(action);
  }).catch((error: unknown) => {
    // A command that started is toasted by the organization provider.
    if (!started && error instanceof SettingsSaveSignInEndedError)
      toastFromHostError(error, "Couldn't save organization changes.");
    throw error;
  });
}
