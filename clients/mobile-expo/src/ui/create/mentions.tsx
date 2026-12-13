import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { useEffect, useState } from "react";
import { ActivityIndicator, Text } from "react-native";
import { useAppearance } from "../appearance";
import { request, type Remote } from "./creation";
import type { Folder } from "./folders";
import { Field, Row, Section, Sheet } from "./sheet";

interface Suggestion {
  label: string;
  detail: string;
  value: string;
}

async function suggestions(
  remote: Remote | null,
  folders: Folder[],
  settings: ChatRunSettings | null,
  query: string,
  trigger: "@" | "/" | "attach",
) {
  const roots =
    trigger === "/" ? [] : folders.map((f) => f.intent.workspacePath);
  if (remote === null) {
    const files = roots.length
      ? ["README.md", "src/App.tsx", "src/checkout.ts"]
      : [];
    return {
      files: files.map((label) => ({
        label,
        detail: roots[0],
        value: "@" + label,
      })),
      commands: [
        {
          label: "/factory-onboarding",
          detail: "Start a factory",
          value: "/factory-onboarding",
        },
      ],
    };
  }
  const [files, directories, commands] = await Promise.all([
    roots.length
      ? request(remote, "workspace.mentionFiles", { roots, query, limit: 24 })
      : null,
    roots.length
      ? request(remote, "workspace.mentionFolders", { roots, query, limit: 12 })
      : null,
    settings && trigger !== "@"
      ? request(remote, "agent.gui.listCommands", {
          harnessId: settings.harnessId,
          profileId: settings.profileId,
          workingDirectory: folders[0]?.intent.workspacePath ?? null,
          workingDirectories: folders.map((f) => f.intent.workspacePath),
        }).catch(() => null)
      : null,
  ]);
  return {
    files: [...(files?.entries ?? []), ...(directories?.entries ?? [])].map(
      (e) => ({
        label: e.relPath + (e.kind === "folder" ? "/" : ""),
        detail: e.workspacePath,
        value: "@" + (roots.length === 1 ? e.relPath : e.absolutePath),
      }),
    ),
    commands:
      commands?.commands.map((e) => {
        const label = "/" + e.name.replace(/^\//, "");
        return { label, detail: e.description, value: label };
      }) ?? [],
  };
}

export function Mentions({
  trigger,
  remote,
  folders,
  settings,
  close,
  insert,
}: {
  trigger: "@" | "/" | "attach";
  remote: Remote | null;
  folders: Folder[];
  settings: ChatRunSettings | null;
  close: () => void;
  insert: (value: string) => void;
}) {
  const { colors } = useAppearance();
  const [query, setQuery] = useState("");
  const [data, setData] = useState<{
    files: Suggestion[];
    commands: Suggestion[];
  } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    const timeout = setTimeout(() => {
      void suggestions(remote, folders, settings, query, trigger).then(
        (results) => {
          if (active) setData(results);
        },
        () => {
          if (active) setFailed(true);
        },
      );
    }, 180);
    return () => {
      clearTimeout(timeout);
      active = false;
    };
  }, [remote, folders, settings, query, trigger]);
  const matches = (item: Suggestion) =>
    (trigger !== "@" || item.value.startsWith("@")) &&
    item.label.toLowerCase().includes(query.toLowerCase());
  return (
    <Sheet title={trigger === "/" ? "Commands" : "Add context"} close={close}>
      <Field
        label={
          trigger === "/"
            ? "Search commands"
            : trigger === "@"
              ? "Search files and folders"
              : "Search files and commands"
        }
        value={query}
        onChange={(value) => {
          if (value !== query) {
            setData(null);
            setFailed(false);
            setQuery(value);
          }
        }}
      />
      {failed ? (
        <Text style={{ color: colors.error, padding: 12 }}>
          Couldn’t load files.
        </Text>
      ) : !data ? (
        <ActivityIndicator color={colors.muted} />
      ) : (
        <>
          {trigger !== "/" && (
            <>
              {" "}
              <Section>Files and folders</Section>
              {!folders.length ? (
                <Text style={{ color: colors.muted, padding: 12 }}>
                  Add a folder to mention files.
                </Text>
              ) : !data.files.length ? (
                <Text style={{ color: colors.muted, padding: 12 }}>
                  No files found.
                </Text>
              ) : null}
              {data.files
                .filter((item) => remote !== null || matches(item))
                .map((item) => (
                  <Row
                    key={item.value}
                    label={item.label}
                    detail={item.detail}
                    icon={item.label.endsWith("/") ? "folder" : "file-text"}
                    onPress={() => insert(item.value)}
                  />
                ))}
            </>
          )}
          {trigger === "attach" && data.commands.some(matches) && (
            <Section>Commands</Section>
          )}
          {trigger === "/" && !data.commands.some(matches) && (
            <Text style={{ color: colors.muted, padding: 12 }}>
              No commands found.
            </Text>
          )}
          {data.commands.filter(matches).map((item, i) => (
            <Row
              key={item.value + String(i)}
              label={item.label}
              detail={item.detail}
              icon="terminal"
              onPress={() => insert(item.value)}
            />
          ))}
        </>
      )}
    </Sheet>
  );
}
