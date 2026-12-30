import { useEpicTerminalAuthority } from "@/hooks/terminal/use-epic-terminal-authority";
import type { EpicTerminalRef } from "@/stores/epics/canvas/types";

/**
 * A terminal tab's title and rename through its host authority: the plain
 * verbs (`terminal.plain.rename`, the projection's title) on a capable host,
 * and `mode` telling the caller when to fall back to the legacy reads
 * (`terminal.list`, `terminal.rename`).
 */
export interface TerminalTabControl {
  readonly mode: "unknown" | "legacy" | "capable";
  readonly displayTitle: string;
  /**
   * The program running in the terminal while its title is one the person
   * gave it, which then does not name the program; `null` otherwise.
   */
  readonly hiddenProcessName: string | null;
  readonly canMutate: boolean;
  readonly rename: (title: string) => void;
}

/**
 * Shared by the tab strip and the phone's current-tile bar, so a terminal
 * reads the same title and renames the same way on both. A host that serves
 * only the plain verbs (the Automations host) is never sent the legacy ones.
 */
export function useTerminalTabControl(
  epicId: string,
  tab: EpicTerminalRef,
): TerminalTabControl {
  const controller = useEpicTerminalAuthority({ epicId, node: tab });
  const rename = controller.rename;
  const terminalId = tab.id;
  const viewModel = controller.viewModel;
  const canMutate =
    controller.canMutate &&
    !controller.migrationPending &&
    controller.projection !== undefined;
  return {
    mode: controller.capability,
    displayTitle: viewModel?.displayTitle ?? tab.name,
    hiddenProcessName:
      (viewModel?.manualTitle?.trim() ?? "").length > 0
        ? (viewModel?.activeProcessName ?? null)
        : null,
    canMutate,
    rename: (title) => {
      if (!controller.canMutate) return;
      rename.mutate({
        hostId: tab.hostId,
        terminalId,
        manualTitle: title,
      });
    },
  };
}

/**
 * Whether the legacy title read applies: only on a `legacy` host (or a tile
 * with no authority). Not while the mode is still `unknown`: the title then
 * comes from the authority anyway, and a host that serves only the plain
 * verbs (the Automations host) would refuse the read.
 */
export function terminalTabUsesLegacyReads(
  control: TerminalTabControl | null,
): boolean {
  return control === null || control.mode === "legacy";
}

export function canRenameTerminalTab(
  control: TerminalTabControl | null,
): boolean {
  return (
    control === null ||
    control.mode === "legacy" ||
    (control.mode === "capable" && control.canMutate)
  );
}

/** The title to show: the authority's once it is capable or still deciding. */
export function terminalTabDisplayTitle(
  control: TerminalTabControl | null,
  fallbackTitle: string,
): string {
  if (control?.mode === "capable" || control?.mode === "unknown") {
    return control.displayTitle;
  }
  return fallbackTitle;
}
