import { labelNameKey } from "@traycer/protocol/host/organization/label-name";
import type {
  LabelCatalogCommand,
  LabelDefinition,
} from "@traycer/protocol/host/organization/schemas";
import type {
  OrganizationCommandAction,
  OrganizationContextValue,
} from "@/hooks/organization/organization-context";
import { sendOnPress, type WritePress } from "@/hooks/use-write-press";
import { SettingsSaveSignInEndedError } from "@/lib/environment/settings-save-follow";
import { toastFromHostError } from "@/lib/host-error-toast";
import { overMenu } from "@/lib/toast/over-menu";
import { LABEL_COLORS } from "./label-colors";

/** Names reserved for system labels. Factory is a system task type, not a label. */
const SYSTEM_LABEL_NAMES: ReadonlySet<string> = new Set([
  "imported",
  "automation",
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
  const key = labelNameKey(name.trim());
  return (
    SYSTEM_LABEL_NAMES.has(key) &&
    (currentName === null || key !== labelNameKey(currentName))
  );
}

/** What a name already used in the label's own catalog is refused with. */
export function labelNameTakenRefusal(takenName: string): string {
  return `A label named “${takenName}” already exists.`;
}

/**
 * The command that creates a label in `catalogOwnerId`'s catalog. The owner
 * is named only for a team's: a host that reads no owner creates the label in
 * the person's own catalog.
 */
export function createLabelCommand(
  label: {
    readonly labelId: string;
    readonly name: string;
    readonly color: string;
  },
  catalogOwnerId: string,
  userId: string | null,
): Extract<LabelCatalogCommand, { operation: "create" }> {
  return {
    operation: "create",
    labelId: label.labelId,
    name: label.name,
    color: label.color,
    ...(catalogOwnerId === userId ? {} : { ownerId: catalogOwnerId }),
  };
}

/** The longest name a label may have. */
export const LABEL_NAME_MAX_LENGTH = 80;

/** Blue first, as a new label has always started on Blue; Gray last. */
const NEW_LABEL_COLOR_ORDER = [...LABEL_COLORS.slice(1), LABEL_COLORS[0]].map(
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
      overMenu(() =>
        toastFromHostError(error, "Couldn't save organization changes."),
      );
    throw error;
  });
}
