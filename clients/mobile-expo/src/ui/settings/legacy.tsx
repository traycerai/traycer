import { useState, type ComponentType } from "react";
import { Note, Page, Picker, Row } from "./controls";
import { EnvironmentPanel } from "./environment";
import { useSettings } from "./frame";
import type { SettingsSectionId } from "./sections";

/** The section names the panels not yet moved to `useSettings` were built on. */
export type LegacySection =
  | "Providers"
  | "Connectors"
  | "Skills"
  | "Permissions"
  | "Agents"
  | "Model routing"
  | "Variables & shells"
  | "Secrets"
  | "Sandboxes"
  | "Storage"
  | "Members"
  | "Overview";

const areas: Partial<Record<LegacySection, readonly string[]>> = {
  Permissions: ["Modes", "Judge", "Rules", "Activity", "Browser"],
  "Model routing": ["Plan", "Equivalent models", "Overrides"],
};

const ids: Record<LegacySection, SettingsSectionId> = {
  Providers: "providers",
  Connectors: "mcp-servers",
  Skills: "skills",
  Permissions: "permissions",
  Agents: "agents",
  "Model routing": "fallback",
  "Variables & shells": "shell",
  Secrets: "secrets",
  Sandboxes: "sandboxes",
  Storage: "storage",
  Members: "members",
  Overview: "host",
};

export function legacyPanel(section: LegacySection): ComponentType {
  return function LegacyPanel() {
    const { environments, remote, open } = useSettings();
    const { selected, bound } = environments;
    const choices = areas[section];
    const [area, setArea] = useState(choices?.[0] ?? "");
    return (
      <Page>
        {selected && <Note>{selected.label}</Note>}
        {choices && (
          <Row label="Show">
            <Picker
              label="Show"
              options={choices}
              value={area}
              onChange={setArea}
            />
          </Row>
        )}
        <EnvironmentPanel
          section={section}
          remote={remote}
          area={area}
          environmentId={selected?.id ?? null}
          matchesHost={selected?.id === bound?.id}
          open={(next) => open(ids[next], null)}
        />
      </Page>
    );
  };
}
