import Feather from "@expo/vector-icons/Feather";
import type { WorkspaceBrowseFoldersResponseV11 } from "@traycer/protocol/host/workspace/unary-schemas";
import type { WorktreeBranch } from "@traycer/protocol/host/worktree-schemas";
import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import type { ComputerClient } from "../../client";
import { common, useAppearance } from "../appearance";
import { request, type Remote } from "./creation";
import {
  basename,
  browse,
  location,
  prepare,
  recentFolders,
  type Folder,
} from "./folders";
import { Field, Row, Section, Sheet } from "./sheet";

export function Workspaces({
  computer,
  folders,
  onChange,
  disabled,
}: {
  computer: ComputerClient;
  folders: Folder[];
  onChange: (folders: Folder[]) => void;
  disabled: boolean;
}) {
  const { colors } = useAppearance();
  const [page, setPage] = useState<"computer" | "folders" | null>(null);
  const first = folders[0];
  const close = () => setPage(null);
  const label = first
    ? `${first.label} · ${location(first)}${folders.length > 1 ? " +" + String(folders.length - 1) : ""}`
    : "Add folder";
  return (
    <View style={styles.row}>
      <Pressable
        disabled={disabled}
        accessibilityRole="button"
        accessibilityLabel="Computer"
        accessibilityValue={{ text: computer.name }}
        style={({ pressed }) => [
          styles.chip,
          { maxWidth: "46%" },
          pressed && common.pressed,
        ]}
        onPress={() => setPage("computer")}
      >
        <Feather name="monitor" color={colors.muted} size={15} />
        <Text numberOfLines={1} style={[styles.label, { color: colors.text }]}>
          {computer.name}
        </Text>
        <Feather name="chevron-down" size={13} color={colors.muted} />
      </Pressable>
      <Pressable
        disabled={disabled}
        accessibilityRole="button"
        accessibilityLabel={label}
        style={({ pressed }) => [styles.chip, pressed && common.pressed]}
        onPress={() => setPage("folders")}
      >
        <Feather
          name={first ? "folder" : "folder-plus"}
          color={colors.muted}
          size={15}
        />
        <Text numberOfLines={1} style={[styles.label, { color: colors.text }]}>
          {label}
        </Text>
        {first && (
          <Feather name="chevron-down" size={13} color={colors.muted} />
        )}
      </Pressable>
      {page === "computer" && (
        <Sheet title="Computer" close={close}>
          <Row label={computer.name} selected icon="monitor" onPress={close} />
        </Sheet>
      )}
      {page === "folders" && (
        <FolderPicker
          remote={computer.remote}
          close={close}
          folders={folders}
          onChange={onChange}
        />
      )}
    </View>
  );
}

function FolderPicker({
  remote,
  close,
  folders,
  onChange,
}: {
  remote: Remote | null;
  close: () => void;
  folders: Folder[];
  onChange: (next: Folder[]) => void;
}) {
  const { colors } = useAppearance();
  const [recent, setRecent] = useState<string[] | null>(null);
  const [choice, setChoice] = useState<Folder | "browse" | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const active = useRef(false);
  const pending = useRef(false);
  useEffect(() => {
    active.current = true;
    void recentFolders(remote).then(
      (paths) => {
        if (active.current) setRecent(paths);
      },
      () => {
        if (active.current) {
          setRecent([]);
          setError("Couldn’t load recent folders.");
        }
      },
    );
    return () => {
      active.current = false;
    };
  }, [remote]);
  async function add(path: string) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      const next = await prepare(remote, path);
      if (!active.current) return;
      if (
        !folders.some(
          (f) => f.intent.workspacePath === next.intent.workspacePath,
        )
      )
        onChange([...folders, next]);
      setChoice(null);
    } catch {
      setError("Couldn’t add this folder. Check the path and try again.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  function back() {
    setChoice(null);
    setError("");
  }
  const remaining = recent?.filter(
    (path) => !folders.some((f) => f.intent.workspacePath === path),
  );
  return (
    <Sheet
      title={
        choice === "browse"
          ? "Add folder"
          : (choice?.label ?? "Folder and branch")
      }
      close={close}
      back={choice ? back : undefined}
    >
      {!!error && (
        <Text
          accessibilityRole="alert"
          style={{ color: colors.error, padding: 12 }}
        >
          {error}
        </Text>
      )}
      {busy ? (
        <ActivityIndicator color={colors.muted} />
      ) : choice === "browse" ? (
        <Browse remote={remote} add={add} />
      ) : choice ? (
        <Location
          remote={remote}
          folder={choice}
          onSave={(next) => {
            onChange(folders.map((f) => (f === choice ? next : f)));
            back();
          }}
          promote={
            choice === folders[0]
              ? null
              : () => {
                  onChange([choice, ...folders.filter((f) => f !== choice)]);
                  back();
                }
          }
          remove={() => {
            onChange(folders.filter((f) => f !== choice));
            setRecent([choice.intent.workspacePath, ...(remaining ?? [])]);
            back();
          }}
        />
      ) : (
        <>
          {folders.map((f, i) => (
            <Row
              key={f.intent.workspacePath}
              icon="folder"
              label={f.label}
              detail={`${i === 0 ? "Primary · " : ""}${location(f)}`}
              more
              onPress={() => setChoice(f)}
            />
          ))}
          <Row
            label="Add folder"
            icon="plus"
            more
            onPress={() => setChoice("browse")}
          />
          {remaining === undefined ? (
            <ActivityIndicator color={colors.muted} />
          ) : (
            remaining.length > 0 && (
              <>
                <Section>Recent</Section>
                {remaining.map((path) => (
                  <Row
                    key={path}
                    icon="folder"
                    label={basename(path)}
                    detail={path}
                    onPress={() => void add(path)}
                  />
                ))}
              </>
            )
          )}
        </>
      )}
    </Sheet>
  );
}

function Browse({
  remote,
  add,
}: {
  remote: Remote | null;
  add: (path: string) => void;
}) {
  const { colors } = useAppearance();
  const [path, setPath] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const [hidden, setHidden] = useState(false);
  const [data, setData] = useState<WorkspaceBrowseFoldersResponseV11 | null>(
    null,
  );
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    void browse(remote, path).then(
      (listing) => {
        if (active) {
          setData(listing);
          setTyped(listing.directoryPath);
        }
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [remote, path, retry]);
  function visit(next: string | null) {
    setFailed(false);
    setData(null);
    setPath(next);
    setRetry((n) => n + 1);
  }
  const go = () => visit(typed.trim() || null);
  return (
    <>
      <Field
        label="Folder path"
        value={typed}
        onChange={setTyped}
        onSubmit={go}
      />
      {failed ? (
        <Row
          icon="refresh-cw"
          label="Couldn’t open folder. Try again"
          onPress={go}
        />
      ) : !data ? (
        <ActivityIndicator color={colors.muted} />
      ) : (
        <>
          {typed !== data.directoryPath ? (
            <Row label="Go to folder" icon="arrow-right" onPress={go} />
          ) : (
            <Row
              label="Add this folder"
              icon="folder-plus"
              detail={data.directoryPath}
              onPress={() => add(data.directoryPath)}
            />
          )}
          {data.parentPath !== null && (
            <Row
              icon="arrow-up"
              label="Parent folder"
              onPress={() => visit(data.parentPath)}
            />
          )}
          {data.entries.some((e) => e.hidden) && (
            <Row
              icon={hidden ? "eye-off" : "eye"}
              label={hidden ? "Hide hidden folders" : "Show hidden folders"}
              onPress={() => setHidden(!hidden)}
            />
          )}
          {data.entries
            .filter((e) => hidden || !e.hidden)
            .map((entry) => (
              <Row
                key={entry.path}
                icon="folder"
                label={entry.name}
                onPress={() => visit(entry.path)}
                more
              />
            ))}
        </>
      )}
    </>
  );
}

function Location({
  remote,
  folder,
  onSave,
  remove,
  promote,
}: {
  remote: Remote | null;
  folder: Folder;
  onSave: (next: Folder) => void;
  remove: () => void;
  promote: (() => void) | null;
}) {
  const { intent, currentBranch, others } = folder;
  const { workspacePath, repoIdentifier, isPrimary } = intent;
  const base = { workspacePath, repoIdentifier, isPrimary };
  const initial =
    intent.kind === "worktree" && intent.branch.type === "new"
      ? intent.branch
      : null;
  const [name, setName] = useState(initial?.name ?? folder.proposed);
  const [source, setSource] = useState(initial?.source ?? currentBranch);
  const [branches, setBranches] = useState<WorktreeBranch[]>([]);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (!editing || remote === null) return;
    let active = true;
    void request(remote, "worktree.listBranches", {
      workspacePath,
      includeRemote: true,
    }).then(
      (result) => {
        if (active) setBranches(result.branches);
      },
      () => {
        if (active) setBranches([]);
      },
    );
    return () => {
      active = false;
    };
  }, [editing, remote, workspacePath]);
  if (editing)
    return (
      <>
        <Section>New worktree</Section>
        <Field label="Branch name" value={name} onChange={setName} />
        <Section>Start from</Section>
        {Array.from(
          new Set([currentBranch, ...branches.map((b) => b.name)]),
        ).map(
          (branch) =>
            branch && (
              <Row
                key={branch}
                label={branch}
                selected={source === branch}
                icon="git-branch"
                onPress={() => setSource(branch)}
              />
            ),
        )}
        <Row
          label="Use new worktree"
          icon="check"
          disabled={!name.trim() || !source}
          onPress={() => {
            if (source)
              onSave({
                ...folder,
                intent: {
                  ...base,
                  kind: "worktree",
                  scripts: null,
                  branch: {
                    type: "new",
                    name: name.trim(),
                    source,
                    carryUncommittedChanges: false,
                  },
                },
              });
          }}
        />
        <Row label="Cancel" onPress={() => setEditing(false)} />
      </>
    );
  return (
    <>
      <Section>Location</Section>
      <Row
        label="Local"
        icon="folder"
        detail={workspacePath}
        selected={intent.kind === "local"}
        onPress={() =>
          onSave({ ...folder, intent: { ...base, kind: "local" } })
        }
      />
      {currentBranch && (
        <Row
          label="New worktree"
          icon="git-branch"
          detail={name}
          selected={intent.kind === "worktree"}
          onPress={() => setEditing(true)}
        />
      )}
      {others.length > 0 && <Section>Existing worktree</Section>}
      {others.map((w) => (
        <Row
          key={w.worktreePath}
          icon="git-branch"
          label={w.branch ?? basename(w.worktreePath)}
          detail={w.worktreePath}
          selected={
            intent.kind === "import" && intent.worktreePath === w.worktreePath
          }
          onPress={() =>
            onSave({
              ...folder,
              intent: { ...base, kind: "import", worktreePath: w.worktreePath },
            })
          }
        />
      ))}
      {promote && <Row label="Make primary" icon="star" onPress={promote} />}
      <Row label="Remove folder" icon="minus-circle" onPress={remove} />
    </>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
  chip: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexShrink: 1,
    paddingHorizontal: 4,
  },
  label: { flexShrink: 1, fontSize: 13, fontWeight: "500" },
});
