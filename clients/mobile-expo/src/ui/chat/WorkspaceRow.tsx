import Feather from "@expo/vector-icons/Feather";
import { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { ComputerClient } from "../../client";
import { useAppearance } from "../appearance";
import { request } from "../create/creation";
import { Field, Row, Section, Sheet } from "../create/sheet";

interface Folder {
  root: string;
  name: string;
  branch: string | null;
  missing: boolean;
}

export function useFolders(
  computer: ComputerClient,
  taskId: string,
  chatId: string,
) {
  const [folders, setFolders] = useState<Folder[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [revision, refresh] = useState(0);
  const remote = computer.remote;
  useEffect(() => {
    if (remote === null) return;
    let active = true;
    void request(remote, "worktree.getBinding", {
      epicId: taskId,
      ownerKind: "chat",
      ownerId: chatId,
    }).then(
      ({ binding, missingWorktreePaths }) => {
        if (!active) return;
        const ordered = (binding?.entries ?? [])
          .slice()
          .sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary));
        setFolders(
          ordered.map((entry) => ({
            root: entry.worktreePath ?? entry.workspacePath,
            name:
              entry.workspacePath.split(/[\\/]/).filter(Boolean).pop() ??
              entry.workspacePath,
            branch: entry.branch,
            missing: missingWorktreePaths.includes(entry.workspacePath),
          })),
        );
        setFailed(false);
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [remote, taskId, chatId, revision]);
  const available =
    remote === null
      ? [{ name: "project", root: "project", branch: "main", missing: false }]
      : folders;
  return {
    folders: available,
    failed,
    retry: () => {
      setFailed(false);
      refresh((n) => n + 1);
    },
  };
}

interface WorkspaceProps {
  computer: ComputerClient;
  folders: Folder[] | null;
  failed: boolean;
  retry: () => void;
}
export function WorkspaceRow({
  computer,
  folders,
  failed,
  retry,
  detailed,
  toggle,
}: WorkspaceProps & { detailed: boolean; toggle: (() => void) | null }) {
  const { colors } = useAppearance();
  const [open, setOpen] = useState(false);
  const [showText, setShowText] = useState(false);
  const timer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const folder = folders?.[0];
  const label = failed
    ? "Workspace unavailable"
    : !folders
      ? "Loading…"
      : !folder
        ? "No folder"
        : [folder.name, folder.branch].filter(Boolean).join("  ·  ");
  return (
    <>
      <View style={styles.footer}>
        <Pressable
          accessibilityRole="button"
          onPress={() => setOpen(true)}
          style={[styles.trigger, { maxWidth: "40%" }]}
        >
          <Text
            style={[styles.label, { color: colors.muted }]}
            numberOfLines={1}
          >
            {computer.name}
          </Text>
          <Feather name="chevron-down" size={13} color={colors.muted} />
        </Pressable>
        <Pressable
          accessibilityRole="button"
          onPress={() => setOpen(true)}
          style={[styles.trigger, { flex: 1 }]}
        >
          <Feather name="monitor" size={13} color={colors.muted} />
          <Text
            style={[
              styles.label,
              { color: folder?.missing ? colors.error : colors.muted },
            ]}
            numberOfLines={1}
          >
            {label}
          </Text>
          <Feather name="chevron-down" size={13} color={colors.muted} />
        </Pressable>
        {toggle && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              detailed ? "Leave detailed view" : "Detailed view"
            }
            accessibilityState={{ selected: detailed }}
            hitSlop={8}
            style={[
              styles.eye,
              {
                borderColor: colors.border,
                backgroundColor: detailed ? colors.selected : colors.surface,
              },
            ]}
            onPress={() => {
              toggle();
              setShowText(true);
              if (timer.current) clearTimeout(timer.current);
              timer.current = setTimeout(() => setShowText(false), 2000);
            }}
          >
            <Feather name="eye" size={14} color={colors.text} />
            {showText && (
              <Text style={{ fontSize: 12, color: colors.text }}>
                {detailed ? "Detailed view" : "Focused view"}
              </Text>
            )}
          </Pressable>
        )}
      </View>
      {open && (
        <Sheet title="Workspace" close={() => setOpen(false)}>
          <Section>Computer</Section>
          <Row
            icon="monitor"
            label={computer.name}
            selected
            onPress={() => setOpen(false)}
          />
          <Section>Folders</Section>
          {failed ? (
            <Row
              label="Couldn’t load workspace. Try again."
              icon="refresh-cw"
              onPress={retry}
            />
          ) : folders?.length ? (
            folders.map((entry) => (
              <Row
                key={entry.root}
                label={entry.name}
                icon="folder"
                detail={[
                  entry.root,
                  entry.branch,
                  entry.missing ? "Folder missing" : null,
                ]
                  .filter(Boolean)
                  .join("  ·  ")}
                onPress={() => setOpen(false)}
              />
            ))
          ) : (
            <Text style={{ color: colors.muted, padding: 12 }}>{label}</Text>
          )}
        </Sheet>
      )}
    </>
  );
}

export function FilePicker({
  computer,
  taskId,
  folders,
  failed,
  retry,
  insert,
  close,
}: WorkspaceProps & {
  taskId: string;
  insert: (file: string) => void;
  close: () => void;
}) {
  const { colors } = useAppearance();
  const [query, setQuery] = useState("");
  const [paths, setPaths] = useState<string[] | null>(null);
  const [error, setError] = useState(false);
  const [selection, setSelection] = useState(0);
  const [revision, reload] = useState(0);
  const root = folders?.[selection]?.root;
  const remote = computer.remote;
  useEffect(() => {
    if (!root || !remote) return;
    let active = true;
    const timer = setTimeout(() => {
      void request(remote, "workspace.searchPaths", {
        epicId: taskId,
        reference: { root },
        query,
        kinds: "files",
        limit: 25,
      }).then(
        (result) => {
          if (!active) return;
          if (
            result.outcome !== "ready" ||
            result.epicId !== taskId ||
            !("root" in result) ||
            result.root !== root
          ) {
            setError(true);
            return;
          }
          setPaths(result.results.map((item) => item.relPath));
        },
        () => {
          if (active) setError(true);
        },
      );
    }, 200);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [remote, taskId, query, root, revision]);
  const rows =
    remote === null
      ? ["README.md", "src/App.tsx", "src/checkout.ts"].filter((path) =>
          path.toLowerCase().includes(query.toLowerCase()),
        )
      : paths;
  const note =
    failed || error
      ? "Couldn’t load files."
      : !root && folders
        ? "No folder is attached to this chat."
        : rows === null
          ? "Loading…"
          : !rows.length
            ? "No files found."
            : null;
  return (
    <Sheet title="Mention a file" close={close}>
      {folders &&
        folders.length > 1 &&
        folders.map((folder, i) => (
          <Row
            key={folder.root}
            label={folder.name}
            icon="folder"
            selected={i === selection}
            onPress={() => {
              if (i === selection) return;
              setSelection(i);
              setPaths(null);
              setError(false);
            }}
          />
        ))}
      <Field
        label="Search files"
        value={query}
        onChange={(value) => {
          if (value === query) return;
          setQuery(value);
          setPaths(null);
          setError(false);
        }}
      />
      {note ? (
        <Text style={{ padding: 12, color: colors.muted }}>{note}</Text>
      ) : (
        rows?.map((path) => (
          <Row
            key={path}
            label={path}
            icon="file-text"
            onPress={() =>
              insert(
                folders && folders.length > 1
                  ? folders[selection].name + "/" + path
                  : path,
              )
            }
          />
        ))
      )}
      {(error || failed) && (
        <Row
          icon="refresh-cw"
          label="Try again"
          onPress={
            failed
              ? retry
              : () => {
                  setError(false);
                  setPaths(null);
                  reload((n) => n + 1);
                }
          }
        />
      )}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  footer: {
    height: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    paddingHorizontal: 6,
  },
  trigger: { height: 44, flexDirection: "row", gap: 6, alignItems: "center" },
  label: { fontSize: 13, flexShrink: 1 },
  eye: {
    borderWidth: 1,
    borderRadius: 16,
    minHeight: 24,
    flexDirection: "row",
    gap: 4,
    alignItems: "center",
    paddingHorizontal: 6,
  },
});
