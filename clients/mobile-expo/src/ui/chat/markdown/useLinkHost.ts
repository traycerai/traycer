import { useEffect, useMemo, useRef } from "react";
import { artifactEpicIdFromLinkPath } from "@/markdown/links/artifact-link-path";
import { resolveArtifactRelativeLinkPath } from "@/markdown/links/resolve-artifact-relative-link";
import { isAbsolutePath } from "@/lib/path/cross-platform-path";
import { toast } from "../../parts";
import { artifactAtPath, openArtifact } from "../../resources/artifacts/open";
import { useOpenFile } from "../../resources/files/useOpenFile";
import { useNavigator, useStage } from "../../shell/navigator";
import { openHostLink } from "../../tools/browser/open";
import type { MarkdownHost } from "./host";
import type { Mention } from "./types";

export interface LinkPlace {
  /** The task the text belongs to. */
  readonly taskId: string;
  /** The computer the text came from, which its localhost links mean. */
  readonly hostId: string;
  /** The folders its file paths are looked up in. Read when one is tapped. */
  readonly roots: () => readonly string[];
  /**
   * For the text of an artifact: the folder names that lead to it. Links in it
   * can then name other artifacts by where they are.
   */
  readonly folder: readonly string[] | null;
  /** What each chat of the task is called, by chat id. */
  readonly names: ReadonlyMap<string, string>;
  /** Shows another chat of the same task, or `null` for the usual way. */
  readonly openChat: ((chatId: string) => void) | null;
}

function couldNotOpen() {
  toast({ message: "Couldn’t open link", tone: "error" });
}

/**
 * Opens what a text names: web pages, pages on its computer, files at a line,
 * artifacts, chats and tasks. Spread it to add what only your screen can do.
 */
export function useLinkHost(place: LinkPlace): MarkdownHost {
  const go = useNavigator();
  const { computer } = useStage();
  const openFile = useOpenFile();
  const live = useRef({ place, go, computer, openFile });
  useEffect(() => {
    live.current = { place, go, computer, openFile };
  });
  // A slow answer must not open over what was tapped after it.
  const taps = useRef(0);
  useEffect(
    () => () => {
      taps.current = -1;
    },
    [],
  );
  const { names, taskId } = place;
  return useMemo<MarkdownHost>(() => {
    async function openPath(path: string, line: number | null) {
      const now = live.current;
      const { remote } = now.computer;
      const { folder, roots } = now.place;
      if (!remote) return couldNotOpen();
      const tap = ++taps.current;
      const absolute = artifactEpicIdFromLinkPath(path) !== null;
      const artifactPath = absolute
        ? path
        : folder && !isAbsolutePath(path)
          ? resolveArtifactRelativeLinkPath(taskId, folder, path)
          : null;
      const found =
        artifactPath === null
          ? null
          : await artifactAtPath(remote, artifactPath).catch(() => null);
      if (taps.current !== tap) return;
      if (found)
        openArtifact(
          live.current.go,
          { id: found.taskId, title: "" },
          { artifactId: found.artifactId, threadId: null },
        );
      else if (absolute) couldNotOpen();
      else live.current.openFile(path, line, roots());
    }

    function openMention(mention: Mention) {
      const { go: navigator, place: here } = live.current;
      taps.current++;
      switch (mention.kind) {
        case "artifact-path":
          void openPath(mention.path, mention.line);
          return;
        case "artifact":
          openArtifact(
            navigator,
            { id: mention.taskId, title: "" },
            { artifactId: mention.artifactId, threadId: null },
          );
          return;
        case "task":
          navigator.openTask({ id: mention.taskId, title: "" });
          return;
        case "agent":
        case "chat": {
          const [task, chatId] =
            mention.kind === "agent"
              ? [taskId, mention.id]
              : [mention.taskId, mention.chatId];
          if (task === taskId && here.openChat) here.openChat(chatId);
          else navigator.openChatId({ id: task, title: "" }, chatId, null);
        }
      }
    }

    return {
      openLink: (url) => {
        taps.current++;
        const { go: navigator, computer: through, place: here } = live.current;
        openHostLink(navigator, {
          computer: through,
          hostId: here.hostId,
          taskId,
          url,
        });
      },
      openFile: (path, line) => void openPath(path, line),
      openMention,
      title: (mention) =>
        mention.kind === "agent"
          ? (names.get(mention.id) ?? null)
          : mention.kind === "chat" && mention.taskId === taskId
            ? (names.get(mention.chatId) ?? null)
            : null,
      openPicture: null,
      renderPicture: null,
    };
  }, [names, taskId]);
}
