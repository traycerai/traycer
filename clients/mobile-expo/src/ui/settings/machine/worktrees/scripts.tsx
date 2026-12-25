import { useState } from "react";
import { Platform, View } from "react-native";
import {
  repoScriptsRequestPayload,
  repoScriptsValueFromScripts,
  type OsForm,
  type RepoScriptsValue,
} from "@/components/workspaces/repo-scripts-form";
import { Field, Group, MainButton, Note, Page, Segments } from "../../controls";
import { useSettings } from "../../frame";
import { keepScripts, reviewedScripts } from "./deletes";
import { branchLabel, type Entry } from "./model";

const systems = ["default", "macos", "linux", "windows"] as const;
type System = (typeof systems)[number];
const systemLabels: Readonly<Record<System, string>> = {
  default: "Default",
  macos: "macOS",
  linux: "Linux",
  windows: "Windows",
};

const fields = [
  {
    which: "setup",
    title: "Setup script",
    footer: "At the project root when a worktree is created.",
    placeholder: "bun install\nmake build",
  },
  {
    which: "teardown",
    title: "Teardown script",
    footer: "At the project root before a worktree is removed.",
    placeholder: "bun run cleanup",
  },
] as const;

function sameForm(left: OsForm, right: OsForm): boolean {
  return systems.every((system) => left[system] === right[system]);
}

/** The scripts one worktree is deleted with, looked over before that. */
export function ScriptsSheet({
  hostId,
  entry,
  editable,
}: {
  hostId: string;
  entry: Entry;
  editable: boolean;
}) {
  const { back } = useSettings();
  const [seed] = useState<RepoScriptsValue>(() =>
    repoScriptsValueFromScripts(
      reviewedScripts(hostId, entry.worktreePath) ?? entry.scripts,
    ),
  );
  const [value, setValue] = useState(seed);
  const [system, setSystem] = useState<System>("default");
  const changed =
    !sameForm(seed.setup, value.setup) ||
    !sameForm(seed.teardown, value.teardown);
  return (
    <Page>
      <Note>
        {`Edit the setup and teardown scripts for ${branchLabel(entry)}.\n${entry.worktreePath}`}
      </Note>
      {entry.inUse && <Note>This worktree is in use by an active agent.</Note>}
      <View style={{ gap: 7 }}>
        <Segments
          label="Operating system"
          options={systems}
          value={system}
          onChange={setSystem}
          display={(option) => systemLabels[option]}
        />
        {system !== "default" && (
          <Note>
            Platform scripts override Default. Leave blank to use Default.
          </Note>
        )}
      </View>
      {fields.map(({ which, title, footer, placeholder }) => (
        <Group key={which} title={title} footer={footer}>
          <Field
            label={title}
            placeholder={placeholder}
            multiline
            keyboard={Platform.OS === "ios" ? "ascii-capable" : undefined}
            value={value[which][system]}
            disabled={!editable}
            onChange={(text) =>
              setValue((old) => ({
                ...old,
                [which]: { ...old[which], [system]: text },
              }))
            }
          />
        </Group>
      ))}
      <MainButton
        label="Save"
        busy={false}
        disabled={!editable || !changed}
        onPress={() => {
          keepScripts(
            hostId,
            entry.worktreePath,
            repoScriptsRequestPayload(value),
          );
          back();
        }}
      />
    </Page>
  );
}
