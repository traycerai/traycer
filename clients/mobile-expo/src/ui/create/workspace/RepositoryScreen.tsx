import type { RepoBranchPrefixState } from "@traycer/protocol/host/worktree-schemas";
import { useMemo, useState } from "react";
import { StyleSheet, TextInput, View } from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import {
  repoScriptsRequestPayload,
  repoScriptsValueFromScripts,
  type OsForm,
  type RepoScriptsSeed,
} from "@/components/workspaces/repo-scripts-form";
import { regenerateSingleWorkspaceBranchName } from "@/lib/worktree/default-branch-name";
import { resolveEffectiveBranchPrefix } from "@/lib/worktree/effective-branch-prefix";
import { pickFriendlyBranchSuffix } from "@/lib/worktree/random-friendly-name";
import { worktreeBranchPrefixError } from "@/lib/worktree/worktree-branch-prefix-validation";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useAppearance } from "../../appearance";
import {
  AppText,
  Group,
  PrimaryButton,
  Row,
  Segmented,
  SkeletonRows,
  toast,
} from "../../parts";
import { useBar } from "../../shell/bar";
import { request } from "../creation";
import { folderSummaries, hostWorktrees, useHostRead } from "../read";
import { useLentFolders, type FolderRow, type Folders } from "./folders";

const ALL_WORKTREES = {
  includeActivity: false,
  activityPaths: null,
  cursor: null,
  limit: null,
  forceRefresh: false,
} as const;
const systems = [
  { value: "default", label: "Default" },
  { value: "macos", label: "macOS" },
  { value: "linux", label: "Linux" },
  { value: "windows", label: "Windows" },
] as const;
type System = keyof OsForm;

/** What runs when a worktree of this repository is made or removed, and how its branches are named. */
export function RepositoryScreen({ path }: { path: string }) {
  const folders = useLentFolders();
  const row = folders?.rows.find((item) => item.path === path);
  if (!folders || !row || row.summary === null) return null;
  return <Repository folders={folders} row={row} />;
}

function Repository({ folders, row }: { folders: Folders; row: FolderRow }) {
  const { intent, summary, path } = row;
  const worktree = intent?.kind === "import" ? intent.worktreePath : null;
  const fork = intent?.kind === "worktree" ? intent : null;
  const ref =
    fork === null
      ? null
      : fork.branch.type === "new"
        ? fork.branch.source
        : fork.branch.name;
  const committed = useHostRead(
    folderSummaries,
    folders.remote,
    ref === null
      ? null
      : {
          workspacePaths: [],
          scriptRefs: [{ workspacePath: path, ref }],
          forceRefresh: false,
        },
  );
  const listed = useHostRead(
    hostWorktrees,
    worktree === null ? null : folders.remote,
    ALL_WORKTREES,
  );
  const waiting =
    (ref !== null && committed.data === null && committed.error === null) ||
    (worktree !== null && listed.data === null && listed.error === null);
  if (summary === null) return null;
  if (waiting) return <SkeletonRows count={5} />;
  const seed: RepoScriptsSeed | null =
    worktree !== null
      ? (listed.data?.worktrees.find((item) => item.worktreePath === worktree)
          ?.scripts ?? summary.scripts)
      : fork !== null
        ? (fork.scripts ??
          (committed.error !== null
            ? null
            : (committed.data?.scriptsAtRefs.at(0)?.scripts ??
              summary.scripts)))
        : summary.scripts;
  return (
    <RepositoryForm
      folders={folders}
      row={row}
      seed={seed}
      unread={committed.error !== null && fork?.scripts === null}
      target={worktree ?? path}
    />
  );
}

function RepositoryForm({
  folders,
  row,
  seed,
  unread,
  target,
}: {
  folders: Folders;
  row: FolderRow;
  seed: RepoScriptsSeed | null;
  unread: boolean;
  target: string;
}) {
  const [saved, setSaved] = useState(() => repoScriptsValueFromScripts(seed));
  const [value, setValue] = useState(saved);
  const [busy, setBusy] = useState(false);
  const changed = JSON.stringify(value) !== JSON.stringify(saved);
  const staged = row.intent?.kind === "worktree";
  const { remote } = folders;
  const save = async () => {
    const scripts = repoScriptsRequestPayload(value);
    if (staged) {
      folders.stageScripts(row.path, scripts);
    } else {
      if (remote === null) return;
      setBusy(true);
      try {
        await request(remote, "worktree.setRepoScripts", {
          epicId: "",
          workspacePath: target,
          ...scripts,
        });
      } catch {
        toast({ message: "Couldn't save the scripts.", tone: "error" });
        setBusy(false);
        return;
      }
      setBusy(false);
      hostWorktrees.forget(remote);
      void folders.refresh();
    }
    setSaved(value);
    toast({ message: "Saved", tone: "success" });
  };
  useBar({
    title: "Repository settings",
    right: [
      {
        label: "Save",
        prominent: true,
        disabled: !changed || busy,
        onPress: () => void save(),
      },
    ],
  });
  const note =
    row.intent?.kind === "worktree"
      ? row.intent.branch.type === "new"
        ? "Saved for the new worktree. Setup runs when the agent starts."
        : "Saved for the new worktree created from this branch."
      : row.intent?.kind === "import"
        ? "Changes apply to this worktree only."
        : "Saved in this checkout. Commit the scripts file under .traycer/ to share them.";
  return (
    <KeyboardAwareScrollView
      bottomOffset={24}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="interactive"
      contentInsetAdjustmentBehavior="automatic"
    >
      <Script
        title="Setup script"
        note="At the project root when a worktree is created."
        value={value.setup}
        onChange={(setup) => setValue((held) => ({ ...held, setup }))}
      />
      <Script
        title="Teardown script"
        note="At the project root before a worktree is removed."
        value={value.teardown}
        onChange={(teardown) => setValue((held) => ({ ...held, teardown }))}
      />
      <View style={styles.note}>
        <AppText kind="footnote" tone="muted">
          {note}
        </AppText>
        {unread && (
          <AppText kind="footnote" tone="notice">
            Couldn't read this branch's committed scripts — starting blank.
            Saving will set new scripts for the worktree.
          </AppText>
        )}
      </View>
      {row.git && <BranchPrefix folders={folders} row={row} />}
    </KeyboardAwareScrollView>
  );
}

function Script({
  title,
  note,
  value,
  onChange,
}: {
  title: string;
  note: string;
  value: OsForm;
  onChange: (value: OsForm) => void;
}) {
  const { colors } = useAppearance();
  const [system, setSystem] = useState<System>("default");
  return (
    <View style={styles.script}>
      <AppText kind="headline" accessibilityRole="header">
        {title}
      </AppText>
      <AppText kind="footnote" tone="muted">
        {note}
      </AppText>
      <Segmented
        label={`${title} system`}
        options={systems.map((item) => ({
          value: item.value,
          label:
            item.value !== "default" && value[item.value].trim()
              ? `${item.label} •`
              : item.label,
        }))}
        value={system}
        onChange={setSystem}
      />
      <TextInput
        accessibilityLabel={title}
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        smartInsertDelete={false}
        multiline
        placeholder={system === "default" ? "bun install" : "Same as Default"}
        placeholderTextColor={colors.muted}
        value={value[system]}
        onChangeText={(text) => onChange({ ...value, [system]: text })}
        style={[
          styles.code,
          { color: colors.text, backgroundColor: colors.row },
        ]}
      />
    </View>
  );
}

function BranchPrefix({ folders, row }: { folders: Folders; row: FolderRow }) {
  const { colors } = useAppearance();
  const { remote, rows } = folders;
  const { path, summary, intent } = row;
  const global = useSettingsStore((state) => state.worktreeBranchPrefix);
  const state: RepoBranchPrefixState = summary?.repoBranchPrefix ?? {
    status: "absent",
  };
  const effective = resolveEffectiveBranchPrefix(state, global, path);
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [offer, setOffer] = useState<{ old: string; next: string } | null>(
    null,
  );
  const error = draft === null ? null : worktreeBranchPrefixError(draft);
  const git = useMemo(
    () =>
      rows.flatMap((item) =>
        item.git && item.summary !== null ? [item.summary] : [],
      ),
    [rows],
  );
  const own = state.status === "present";
  const save = async (branchPrefix: string | null) => {
    if (remote === null) return;
    setBusy(true);
    try {
      const { updated } = await request(
        remote,
        "worktree.setRepoBranchPrefix",
        { epicId: "", workspacePath: path, branchPrefix },
      );
      if (!updated) {
        toast({
          message: `Couldn't ${branchPrefix === null ? "remove" : "save"} — this folder isn't a git repository (or is no longer one).`,
          tone: "error",
        });
      } else {
        const next = regenerateSingleWorkspaceBranchName({
          workspaces: git,
          globalBranchPrefix: global,
          workspacePath: path,
          freshRepoBranchPrefix:
            branchPrefix === null
              ? { status: "absent" }
              : { status: "present", value: branchPrefix },
          suffix: pickFriendlyBranchSuffix(),
        });
        const old =
          intent?.kind === "worktree" &&
          intent.branch.type === "new" &&
          intent.branch.collision === "random"
            ? intent.branch.name
            : null;
        if (old !== null && next !== null) setOffer({ old, next });
        setDraft(null);
        void folders.refresh();
      }
    } catch {
      toast({ message: "Couldn't save the branch prefix.", tone: "error" });
    }
    setBusy(false);
  };
  return (
    <>
      <Group
        title="Branch prefix"
        footer={
          error ??
          effective.warning ??
          `New branches here start with ${effective.value === "" ? "no prefix" : effective.value}`
        }
      >
        <Row
          title="Global default"
          subtitle={global === "" ? "No prefix" : global}
          trailing={!own && draft === null ? "check" : undefined}
          disabled={busy}
          onPress={() => {
            if (own) void save(null);
            setDraft(null);
          }}
        />
        <Row
          title="Custom prefix"
          subtitle={
            own ? (state.value === "" ? "No prefix" : state.value) : undefined
          }
          trailing={own || draft !== null ? "check" : undefined}
          disabled={busy}
          onPress={() => setDraft(own ? state.value : effective.value)}
        />
        {draft !== null && (
          <TextInput
            accessibilityLabel="Prefix"
            autoCapitalize="none"
            autoCorrect={false}
            autoFocus
            spellCheck={false}
            placeholder="No prefix"
            placeholderTextColor={colors.muted}
            returnKeyType="done"
            value={draft}
            onChangeText={setDraft}
            onSubmitEditing={() => {
              if (error === null) void save(draft);
            }}
            style={[styles.prefix, { color: colors.text }]}
          />
        )}
      </Group>
      {draft !== null && (
        <PrimaryButton
          label="Save prefix"
          kind="secondary"
          busy={busy}
          disabled={error !== null}
          onPress={() => void save(draft)}
          style={styles.button}
        />
      )}
      {offer !== null && (
        <Group
          title="Update the staged branch name?"
          footer={`The new branch is called ${offer.old}.`}
        >
          <Row
            title="Use new prefix"
            subtitle={offer.next}
            onPress={() => {
              folders.renameBranch(path, offer.next);
              setOffer(null);
            }}
          />
          <Row title="Keep current" onPress={() => setOffer(null)} />
        </Group>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  script: { paddingHorizontal: 16, paddingTop: 18, gap: 8 },
  code: {
    minHeight: 92,
    borderRadius: 18,
    borderCurve: "continuous",
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 14,
    lineHeight: 20,
    fontFamily: "Menlo",
  },
  note: { paddingHorizontal: 16, paddingVertical: 12, gap: 6 },
  prefix: { minHeight: 50, paddingHorizontal: 16, fontSize: 17 },
  button: { marginHorizontal: 16, marginBottom: 12 },
});
