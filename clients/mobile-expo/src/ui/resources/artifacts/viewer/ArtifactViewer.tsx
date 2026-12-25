import type { ArtifactManifestEntry } from "@/lib/sandbox/artifact-serving/artifact-manifest";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useRef,
  useState,
  type Ref,
} from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import type { Remote } from "../../../../live/directory/rpc";
import { common, useAppearance } from "../../../appearance";
import { openInBrowser } from "../../../chat/markdown/host";
import { AppText, EmptyState, PrimaryButton } from "../../../parts";
import { Sheet } from "../../../shell/sheet";
import { readObject } from "../objects";
import { ArtifactWebView, type ArtifactWebViewRef } from "./native";
import { viewerScript, viewerStyle } from "./page.generated";
import type {
  FromViewer,
  ToViewer,
  ViewerScene,
  ViewerSource,
} from "./protocol";
import { useViewerSlot, type ViewerTurn } from "./slot";
import { useSandboxTheme } from "./theme";

type SceneOf<Scene> = Scene extends ViewerScene
  ? Omit<Scene, "theme" | "size" | "source">
  : never;
/** What to show. The viewer adds the files, the theme and its own size. */
export type ViewerView = SceneOf<ViewerScene>;

/** What the page tells the screen around it; the viewer answers the rest. */
export type ViewerEvent =
  | Exclude<
      FromViewer,
      { type: "read" | "resolve" | "cancel" | "link" | "link-gone" }
    >
  /** The computer no longer has one of the files. */
  | { readonly type: "file-missing"; readonly sha256: string };

export interface ViewerHandle {
  send(message: ToViewer): void;
  find(): void;
  /** `null` when no page is up. */
  snapshot(): Promise<string | null>;
}

function pageFor(scene: ViewerScene): string {
  const data = JSON.stringify(scene).replace(/</g, "\\u003c");
  return (
    '<!doctype html><html><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">' +
    `<style>${viewerStyle}</style><script>window.viewerScene=${data}</script></head>` +
    `<body><script>${viewerScript}</script></body></html>`
  );
}

/**
 * Draws an artifact's own files in the sandbox the web app uses. `view` is
 * read when the page loads, which it does again if the system ended it.
 */
export function ArtifactViewer({
  remote,
  epicId,
  source,
  view,
  scrolls,
  turn,
  outside,
  onEvent,
  ref,
}: {
  remote: Remote;
  epicId: string;
  source: ViewerSource;
  view: () => ViewerView;
  scrolls: boolean;
  turn: ViewerTurn;
  /** The file a page names outside its own artifact, or `null` for none. */
  outside: (path: string) => ArtifactManifestEntry | null;
  onEvent: (event: ViewerEvent) => void;
  ref: Ref<ViewerHandle>;
}) {
  const { colors } = useAppearance();
  const theme = useSandboxTheme();
  const live = useViewerSlot(turn);
  const native = useRef<ArtifactWebViewRef>(null);
  const reads = useRef(new Map<number, AbortController>());
  const [size, setSize] = useState<{ width: number; height: number } | null>(
    null,
  );
  const [page, setPage] = useState<string | null>(null);
  const [link, setLink] = useState<{ id: number; url: string } | null>(null);

  const send = useCallback((message: ToViewer) => {
    void native.current?.send(JSON.stringify(message)).catch(() => undefined);
  }, []);
  useImperativeHandle(
    ref,
    () => ({
      send,
      find: () => void native.current?.find().catch(() => undefined),
      snapshot: async () => (await native.current?.snapshot()) ?? null,
    }),
    [send],
  );

  const compose = useEffectEvent((room: { width: number; height: number }) =>
    setPage(pageFor({ ...view(), source, theme, size: room })),
  );
  const drop = useCallback(() => {
    for (const read of reads.current.values()) read.abort();
    reads.current.clear();
    setLink(null);
    setPage(null);
  }, []);
  const ready = live && size !== null;
  useEffect(() => {
    if (!ready) return;
    if (page === null) compose(size);
  }, [ready, page, size]);
  const leave = useEffectEvent(() => {
    drop();
    onEvent({ type: "status", board: null, status: "disposed" });
  });
  useEffect(() => {
    if (!live) return;
    return () => leave();
  }, [live]);

  const shown = page !== null;
  const { manifest } = source;
  useEffect(() => {
    if (shown) send({ type: "theme", theme });
  }, [shown, theme, send]);
  useEffect(() => {
    if (shown) send({ type: "manifest", manifest });
  }, [shown, manifest, send]);

  function read(ask: Extract<FromViewer, { type: "read" }>): void {
    const { id, sha256, offset, length } = ask;
    const lifetime = new AbortController();
    reads.current.set(id, lifetime);
    void readObject(
      remote,
      epicId,
      sha256,
      offset,
      length,
      true,
      lifetime.signal,
    )
      .catch(() => ({ unavailable: "failed" }))
      .then((reply) => {
        if (!reads.current.delete(id) || lifetime.signal.aborted) return;
        send({ type: "read", id, reply });
        if ("unavailable" in reply && reply.unavailable === "missing")
          onEvent({ type: "file-missing", sha256 });
      });
  }

  function hear(message: FromViewer): void {
    switch (message.type) {
      case "read":
        read(message);
        return;
      case "cancel":
        reads.current.get(message.id)?.abort();
        reads.current.delete(message.id);
        return;
      case "resolve":
        send({
          type: "resolved",
          id: message.id,
          reply: outside(message.path) ?? "missing",
        });
        return;
      case "link":
        if (link !== null) send({ type: "link", id: link.id, opened: false });
        setLink({ id: message.id, url: message.url });
        return;
      case "link-gone":
        setLink((shownLink) =>
          shownLink?.id === message.id ? null : shownLink,
        );
        return;
      default:
        onEvent(message);
    }
  }

  function decide(opened: boolean): void {
    if (link === null) return;
    send({ type: "link", id: link.id, opened });
    setLink(null);
    if (opened) openInBrowser(link.url);
  }

  if (ArtifactWebView === null)
    return (
      <EmptyState
        symbol="desktopcomputer"
        title="This artifact opens in the desktop app."
      />
    );
  return (
    <View
      style={[common.fill, { backgroundColor: colors.background }]}
      onLayout={({ nativeEvent: { layout } }) => {
        const { width, height } = layout;
        if (width > 0 && height > 0) setSize({ width, height });
      }}
    >
      {live && page !== null && (
        <ArtifactWebView
          ref={native}
          page={page}
          scrolls={scrolls}
          onMessage={(event) => hear(JSON.parse(event.nativeEvent.message))}
          onEnded={drop}
          style={common.fill}
        />
      )}
      {link !== null && (
        <Sheet
          title="Open this link?"
          detents="fit"
          onClose={() => decide(false)}
        >
          <LinkQuestion url={link.url} decide={decide} />
        </Sheet>
      )}
    </View>
  );
}

function LinkQuestion({
  url,
  decide,
}: {
  url: string;
  decide: (opened: boolean) => void;
}) {
  return (
    <View style={styles.question}>
      <AppText kind="subhead" tone="muted">
        The page wants to open:
      </AppText>
      <ScrollView style={styles.address}>
        <AppText kind="subhead" selectable style={styles.mono}>
          {url}
        </AppText>
      </ScrollView>
      <View style={styles.choices}>
        <PrimaryButton
          kind="secondary"
          label="Cancel"
          onPress={() => decide(false)}
          style={common.fill}
        />
        <PrimaryButton
          label="Open"
          onPress={() => decide(true)}
          style={common.fill}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  question: { paddingHorizontal: 20, paddingBottom: 20, gap: 12 },
  address: { maxHeight: 260 },
  mono: { fontFamily: "ui-monospace" },
  choices: { flexDirection: "row", gap: 10, paddingTop: 4 },
});
