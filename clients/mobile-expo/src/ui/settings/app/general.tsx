import { reloadAppAsync } from "expo";
import { useEffect, useRef, useState } from "react";
import { Alert } from "react-native";
import { GENERAL } from "@/components/settings/panels/general-settings.definitions";
import {
  setDefaultDetailedView,
  useDefaultDetailedView,
} from "@/stores/courier/courier-detailed-view-store";
import {
  DEFAULT_WORKTREE_BRANCH_PREFIX,
  useSettingsStore,
} from "@/stores/settings/settings-store";
import { pickFriendlyBranchSuffix } from "@/lib/worktree/random-friendly-name";
import { worktreeBranchPrefixError } from "@/lib/worktree/worktree-branch-prefix-validation";
import {
  Choice,
  confirmDestructive,
  Field,
  Group,
  Page,
  Row,
  Toggle,
} from "../controls";
import { AutoArchive } from "./autoArchive";
import { clearLocalAppState } from "./clear";
import { rowOf } from "./definition";

const rows = GENERAL.definitions;
const views = ["focused", "detailed"] as const;
const viewLabels = {
  focused: "Focused view",
  detailed: "Detailed view",
} as const;

export function General() {
  const detailed = useDefaultDetailedView();
  const settings = useSettingsStore();
  return (
    <Page>
      <Group title={rows.chatComposer.label} anchor={rows.chatComposer.anchor}>
        <Choice
          {...rowOf(rows.defaultChatView)}
          options={views}
          value={detailed ? "detailed" : "focused"}
          display={(view) => viewLabels[view]}
          onChange={(view) => setDefaultDetailedView(view === "detailed")}
        />
        <Toggle
          {...rowOf(rows.voiceInput)}
          value={settings.voiceInputEnabled}
          onChange={settings.setVoiceInputEnabled}
        />
        <Toggle
          {...rowOf(rows.mobileSwipeHistory)}
          value={settings.mobileSwipeHistory}
          onChange={settings.setMobileSwipeHistory}
        />
        <Toggle
          {...rowOf(rows.quoteReply)}
          value={settings.quoteReplyEnabled}
          onChange={settings.setQuoteReplyEnabled}
        />
        <Toggle
          {...rowOf(rows.steerOnModEnter)}
          value={settings.steerOnModEnterEnabled}
          onChange={settings.setSteerOnModEnterEnabled}
        />
        <Toggle
          {...rowOf(rows.askBeforeEndingTurn)}
          value={settings.askBeforeEndingTurn}
          onChange={settings.setAskBeforeEndingTurn}
        />
      </Group>
      <BranchPrefix />
      <AutoArchive />
      <Group title={rows.dangerZone.label} anchor={rows.dangerZone.anchor}>
        <Row
          label="Clear local app state"
          detail={rows.localAppState.description ?? undefined}
          anchor={rows.localAppState.anchor}
          destructive
          onPress={() =>
            confirmDestructive({
              title: "Clear local app state?",
              message:
                "This resets app state on this device - open tabs, layout, drafts, settings, and view preferences - then reloads. It can't be undone. You'll stay signed in.",
              action: "Clear local app state",
              onConfirm: () =>
                void clearLocalAppState()
                  .then(() => reloadAppAsync("Local app state cleared"))
                  .catch(() => Alert.alert("Couldn't clear local app state.")),
            })
          }
        />
      </Group>
    </Page>
  );
}

function BranchPrefix() {
  const saved = useSettingsStore((state) => state.worktreeBranchPrefix);
  const save = useSettingsStore((state) => state.setWorktreeBranchPrefix);
  const [edit, setEdit] = useState<string | null>(null);
  const [suffix] = useState(() => pickFriendlyBranchSuffix());
  const draft = edit ?? saved;
  const error = worktreeBranchPrefixError(draft.trim());

  const pending = useRef<string | null>(null);
  useEffect(() => {
    pending.current = edit;
  }, [edit]);
  const commit = useRef(() => {
    const value = pending.current?.trim();
    if (value === undefined || worktreeBranchPrefixError(value) !== null)
      return;
    if (value !== useSettingsStore.getState().worktreeBranchPrefix) save(value);
  });
  useEffect(() => {
    if (edit === null) return;
    const timer = setTimeout(() => commit.current(), 500);
    return () => clearTimeout(timer);
  }, [edit]);
  // Leaving the page inside the delay still keeps a valid prefix.
  useEffect(() => {
    const flush = commit.current;
    return () => flush();
  }, []);

  return (
    <Group
      title={rows.agents.label}
      anchor={rows.branchPrefix.anchor}
      footer={
        error ??
        `New branches start like ${draft.trim()}${suffix} unless a repository sets its own prefix in Repository settings`
      }
    >
      <Row label={rows.branchPrefix.label} />
      <Field
        label="Branch prefix"
        placeholder="traycer/"
        value={draft}
        onChange={setEdit}
      />
      {draft !== DEFAULT_WORKTREE_BRANCH_PREFIX && (
        <Row
          label={`Reset to “${DEFAULT_WORKTREE_BRANCH_PREFIX}”`}
          symbol="arrow.counterclockwise"
          chevron={false}
          onPress={() => {
            setEdit(null);
            save(DEFAULT_WORKTREE_BRANCH_PREFIX);
          }}
        />
      )}
    </Group>
  );
}
