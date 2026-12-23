/**
 * Docs: see ../SETTINGS.md
 * Update that file whenever this settings surface changes.
 */
import type { ReactNode } from "react";
import { AGENT_SELECTION } from "@/components/settings/panels/agents-settings.definitions";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import { AgentSelectionGuideSection } from "./agent-selection-guide-section";

// The guide reaches only the agents Traycer creates; a coding agent's own
// native subagents never read it (traycerai/traycer#1090).
const AGENTS_GUIDE_CAPTION =
  "The guide agents read when they pick a coding agent, model and effort for work they hand off.";

/**
 * Settings ▸ Agents: the selection guide, the markdown file agents read to
 * pick a harness, model and effort. It keeps the full panel height for its
 * editor.
 */
export function AgentsSettingsPanel(): ReactNode {
  return (
    <SettingsPanelShell
      title={AGENT_SELECTION.page.label}
      description={AGENT_SELECTION.page.description}
      fillHeight
    >
      <div className="flex h-full min-h-0 flex-col">
        <p
          className="min-w-0 px-5 pt-5 text-ui-xs text-muted-foreground"
          data-testid="agents-guide-caption"
        >
          {AGENTS_GUIDE_CAPTION}
        </p>
        <AgentSelectionGuideSection />
      </div>
    </SettingsPanelShell>
  );
}
