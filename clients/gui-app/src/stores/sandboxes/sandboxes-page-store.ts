import { create } from "zustand";
import type {
  SandboxOs,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import type { SandboxCreateBelongsTo } from "@/components/hosts/sandbox-create-model";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";

/** A configuration the Sandboxes page is opened on: Personal, or one team. */
export type SandboxesPageConfigurationId = SandboxCreateBelongsTo;

export type SandboxesPageRequest =
  | SandboxesPageConfigurationId
  /** The environment's setup, scrolled to `anchor` in it. */
  | {
      readonly kind: "setup";
      readonly environmentId: string;
      readonly anchor: string;
    }
  | {
      readonly kind: "sandbox";
      readonly summary: Pick<
        SandboxSummary,
        "id" | "environmentId" | "createdBy"
      >;
    };

/** The newest build of `os` in a setup's History. */
export function sandboxSetupHistoryAnchor(os: SandboxOs): string {
  return `sandbox-setup-history-${os}`;
}

export function sandboxSettingsRowAnchor(sandboxId: string): string {
  return `sandbox-row-${sandboxId}`;
}

interface SandboxesPageStore {
  /**
   * What the caller opened Settings for, until the
   * Environment group's pick can follow it.
   */
  readonly requestedConfiguration: SandboxesPageRequest | null;
  /**
   * The pick store's act that opened the page on it (`startFollow`): the
   * pick moves only while no later act has happened.
   */
  readonly requestedAct: number;
}

const INITIAL: SandboxesPageStore = {
  requestedConfiguration: null,
  requestedAct: 0,
};

export const useSandboxesPageStore = create<SandboxesPageStore>(() => INITIAL);

/** Nothing requested: the account changed. */
export function resetSandboxesPage(): void {
  useSandboxesPageStore.setState(INITIAL);
}

/**
 * Opens the page on a configuration or sandbox. The page resolves and follows
 * the request unless the person picks something else first.
 */
export function requestSandboxesPageConfiguration(
  request: SandboxesPageRequest,
): void {
  useSandboxesPageStore.setState({
    requestedConfiguration: request,
    requestedAct: useSettingsEnvironmentPickStore.getState().startFollow(),
  });
}

export function clearRequestedSandboxesConfiguration(): void {
  useSandboxesPageStore.setState({ requestedConfiguration: null });
}
