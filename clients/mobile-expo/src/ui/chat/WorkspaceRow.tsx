import { type ReactNode, useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { ComputerClient } from "../../client";
import { useAppearance } from "../appearance";
import { Glyph, selection, Surface } from "./Chrome";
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
  children,
  detailed,
  toggle,
}: WorkspaceProps & {
  children: ReactNode;
  detailed: boolean;
  toggle: (() => void) | null;
}) {
  const { colors } = useAppearance();
  const [open, setOpen] = useState(false);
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
      <View style={styles.footer} pointerEvents="box-none">
        <Surface style={styles.host} interactive>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={computer.name + ", " + label}
            onPress={() => setOpen(true)}
            style={styles.trigger}
          >
            <Glyph
              name={folder ? "folder" : "desktopcomputer"}
              fallback={folder ? "folder" : "monitor"}
              size={14}
              color={colors.muted}
            />
            <Text
              style={[
                styles.label,
                { color: folder?.missing ? colors.error : colors.muted },
              ]}
              numberOfLines={1}
            >
              {folder?.name ?? (failed ? label : computer.name.split(".")[0])}
            </Text>
          </Pressable>
        </Surface>
        {!!children && <Surface style={styles.models}>{children}</Surface>}
        {toggle && (
          <Surface style={styles.eye} interactive>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                detailed ? "Show Focused view" : "Show Detailed view"
              }
              accessibilityState={{ selected: detailed }}
              style={styles.eye}
              onPress={() => {
                selection();
                toggle();
              }}
            >
              <Glyph
                name={detailed ? "eye.fill" : "eye"}
                fallback="eye"
                size={19}
                color={detailed ? colors.text : colors.muted}
              />
            </Pressable>
          </Surface>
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
  footer: { minHeight: 36, flexDirection: "row", alignItems: "center", gap: 7 },
  trigger: {
    minHeight: 36,
    flexDirection: "row",
    gap: 6,
    alignItems: "center",
    paddingHorizontal: 11,
    flexShrink: 1,
  },
  host: { maxWidth: "37%", borderRadius: 20 },
  models: {
    flex: 1,
    borderRadius: 20,
    paddingHorizontal: 5,
    minHeight: 36,
    justifyContent: "center",
  },
  label: { fontSize: 13, flexShrink: 1 },
  eye: {
    minHeight: 36,
    minWidth: 36,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
    marginLeft: "auto",
  },
});
