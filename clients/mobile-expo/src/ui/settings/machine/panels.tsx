import { SecretsSettingsPanel } from "@/components/settings/panels/secrets-settings-panel";
import type { SettingsPanels } from "../frame";
import { sectionPanel } from "../agents/section";
import { BrowserPanel } from "./browser";
import { EnvironmentsPanel } from "./environments";
import { HostsPanel } from "./hosts";
import { SandboxesPanel } from "./sandboxes";
import { ShellPanel } from "./shell";
import { StoragePanel } from "./storage";
import { WorktreesPanel } from "./worktrees";

export const machinePanels: SettingsPanels = {
  environments: EnvironmentsPanel,
  host: HostsPanel,
  worktrees: WorktreesPanel,
  shell: ShellPanel,
  secrets: sectionPanel("secrets", SecretsSettingsPanel),
  sandboxes: SandboxesPanel,
  storage: StoragePanel,
  browser: BrowserPanel,
};
