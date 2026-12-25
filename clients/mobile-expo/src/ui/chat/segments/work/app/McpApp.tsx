import { toHostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { JsonObject } from "@traycer/protocol/persistence/chat-sync/json";
import type { ToolCallMcpAppStamp } from "@traycer/protocol/persistence/epic/content-blocks";
import {
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type Ref,
} from "react";
import { Alert, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { chatNoun } from "@/lib/display-title";
import { formatByteSize } from "@/lib/format-byte-size";
import type { SandboxDisplayMode } from "@/lib/sandbox/bridge-host";
import {
  createMcpAppRequestHandler,
  type McpAppApprovalRequest,
  type McpAppDownload,
  type McpAppUnreachableReason,
} from "@/lib/sandbox/mcp-app-bridge";
import { mcpAppDownloadCopy } from "@/lib/sandbox/mcp-app-download-copy";
import type { McpAppRpc } from "@/lib/sandbox/mcp-app-rpc";
import { insertAppMessageDraft } from "@/stores/composer/app-message-draft-store";
import type { ToolSegment } from "@/stores/composer/chat-store";
import {
  call,
  type Answer,
  type HostMethod,
  type Params,
  type Remote,
} from "../../../../../live/directory/rpc";
import { common, useAppearance } from "../../../../appearance";
import {
  AppText,
  IconButton,
  MenuButton,
  PrimaryButton,
  Symbol,
  toast,
  type MenuItem,
} from "../../../../parts";
import { storeFile } from "../../../../resources/files/assets";
import { shareFile } from "../../../../resources/files/share";
import { useNavigator } from "../../../../shell/navigator";
import { openInBrowser } from "../../../markdown/host";
import {
  Ask,
  Buttons,
  CardButton,
  commit,
  Mono,
  OpenCard,
  Why,
} from "../../cards/kit";
import { useCarryTranscript, useTranscript } from "../../context";
import { Breathing } from "../parts";
import { ReadCache, useRead } from "../reads";
import { ToolStep } from "../Steps";
import { AppFrame, type AppFrameRef } from "./AppFrame";

/** The box an app sits in, whatever height it asks for, as on today's phone. */
const HEIGHT = 420;
/** A host call slower than this is shown as waking the agent session. */
const WAKING_AFTER_MS = 700;
/** Each running app is a web process of its own, so only the newest few run. */
const RUNNING = 2;

let running: readonly object[] = [];
const listeners = new Set<() => void>();
function setRunning(next: readonly object[]) {
  running = next;
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Whether this app may run now, and a way to run it before the others. */
function useTurn(): readonly [boolean, () => void] {
  const [own] = useState(() => ({}));
  const leave = () => running.filter((other) => other !== own);
  useEffect(() => {
    setRunning([...running, own]);
    return () => setRunning(running.filter((other) => other !== own));
  }, [own]);
  const turn = useSyncExternalStore(subscribe, () =>
    running.slice(-RUNNING).includes(own),
  );
  return [turn, () => setRunning([...leave(), own])];
}

/** The app's page as it was captured. A captured file never changes. */
const pages = new ReadCache<string | null>({
  limit: 4_000_000,
  weigh: (html) => html?.length ?? 0,
  fresh: (html) => (html === null ? 10_000 : null),
});

const READ_TRIES = 30;

async function readPage(
  remote: Remote,
  epicId: string,
  sha256: string,
): Promise<string | null> {
  for (let tries = 0; tries < READ_TRIES; tries += 1) {
    const answer = await call(
      remote,
      "epic.readArtifactObject",
      { epicId, sha256, want: { kind: "text" } },
      null,
    );
    if (answer.kind === "text") return answer.text;
    if (answer.kind !== "downloading") return null;
    await new Promise((resolve) =>
      setTimeout(resolve, Math.min(500 * 2 ** tries, 4_000)),
    );
  }
  return null;
}

/** The app's own calls, on the computer that holds its agent session. */
function rpcOf(remote: Remote): McpAppRpc {
  return {
    callTool: (params) => ask(remote, "chat.mcpApp.callTool", params),
    readResource: (params) => ask(remote, "chat.mcpApp.readResource", params),
    updateModelContext: (params) =>
      ask(remote, "chat.mcpApp.updateModelContext", params),
  };
}

async function ask<Method extends HostMethod>(
  remote: Remote,
  method: Method,
  params: Params<Method>,
): Promise<Answer<Method>> {
  try {
    return await call(remote, method, params, null);
  } catch (error) {
    throw toHostRpcError(error, method);
  }
}

/**
 * An app a tool call brought with it, in place of the call. Where it cannot
 * run, the call is drawn as any other.
 */
export function McpApp({
  segment,
  app,
}: {
  segment: ToolSegment;
  app: ToolCallMcpAppStamp;
}) {
  const { remote } = useTranscript().computer;
  const step = <ToolStep segment={segment} />;
  return remote === null ? (
    step
  ) : (
    <Captured segment={segment} app={app} remote={remote} step={step} />
  );
}

function Captured({
  segment,
  app,
  remote,
  step,
}: {
  segment: ToolSegment;
  app: ToolCallMcpAppStamp;
  remote: Remote;
  step: ReactNode;
}) {
  const { colors } = useAppearance();
  const { taskId, holdPlace } = useTranscript();
  const { sha256 } = app.snapshot;
  const navigator = useNavigator();
  const carry = useCarryTranscript();
  const [turn, takeTurn] = useTurn();
  const [whole, setWhole] = useState(false);
  const [details, setDetails] = useState(false);
  const run = useRef<AppRunRef>(null);
  const [page] = useRead(pages, `${taskId}:${sha256}`, () =>
    readPage(remote, taskId, sha256),
  );
  if (page.status === "failed") return step;
  if (page.status === "ready" && page.value === null) return step;
  const html = page.status === "ready" ? page.value : null;

  const items: readonly MenuItem[] = [
    {
      title: "Open full screen",
      symbol: "arrow.up.left.and.arrow.down.right",
      disabled: html === null,
      onPress: () => {
        if (html === null) return;
        setWhole(true);
        navigator.pushRoot({
          title: app.server,
          render: () =>
            carry(
              <WholeApp
                app={app}
                blockId={segment.id}
                html={html}
                onLeave={() => setWhole(false)}
              />,
            ),
        });
      },
    },
    {
      title: "Reload app",
      symbol: "arrow.clockwise",
      disabled: html === null || !turn,
      onPress: () => run.current?.reload(),
    },
    {
      title: details ? "Hide original tool call" : "Show original tool call",
      symbol: "chevron.left.forwardslash.chevron.right",
      onPress: () => {
        holdPlace();
        setDetails(!details);
      },
    },
  ];
  return (
    <View style={styles.row}>
      <View style={styles.head}>
        <Symbol name="macwindow" size={14} color={colors.muted} />
        <AppText kind="subhead" numberOfLines={1} style={styles.server}>
          {app.server}
        </AppText>
        <AppText
          kind="subhead"
          tone="muted"
          numberOfLines={1}
          style={common.fill}
        >
          {app.tool}
        </AppText>
        <MenuButton items={items}>
          <IconButton
            symbol="ellipsis"
            label={`${app.server} app actions`}
            onPress={null}
            tone="muted"
          />
        </MenuButton>
      </View>
      {html === null || whole ? (
        <View style={[styles.box, { backgroundColor: colors.card }]} />
      ) : turn ? (
        <AppRun
          ref={run}
          app={app}
          blockId={segment.id}
          html={html}
          mode="inline"
        />
      ) : (
        <Pressable
          accessibilityRole="button"
          onPress={takeTurn}
          style={[styles.box, styles.waiting, { backgroundColor: colors.card }]}
        >
          <AppText kind="subhead" tone="accent">
            Tap to show
          </AppText>
        </Pressable>
      )}
      {details ? step : null}
    </View>
  );
}

/**
 * The app on a screen of its own. It starts again here: a web page cannot
 * move from one screen to another while it runs.
 */
function WholeApp({
  app,
  blockId,
  html,
  onLeave,
}: {
  app: ToolCallMcpAppStamp;
  blockId: string;
  html: string;
  onLeave: () => void;
}) {
  const left = useEffectEvent(onLeave);
  useEffect(() => left, []);
  return (
    <AppRun
      ref={null}
      app={app}
      blockId={blockId}
      html={html}
      mode="fullscreen"
    />
  );
}

interface AppRunRef {
  reload(): void;
}

/** An app and what it asks the person, until it closes or stops. */
function AppRun({
  app,
  blockId,
  html,
  mode,
  ref,
}: {
  app: ToolCallMcpAppStamp;
  blockId: string;
  html: string;
  mode: SandboxDisplayMode;
  ref: Ref<AppRunRef>;
}) {
  const { colors } = useAppearance();
  const { chat, computer, holdPlace, taskId } = useTranscript();
  const navigator = useNavigator();
  const frame = useRef<AppFrameRef>(null);
  const [run, setRun] = useState(0);
  const [stopped, setStopped] = useState<"crashed" | "closed" | null>(null);
  const [waking, setWaking] = useState(false);
  const [refusal, setRefusal] = useState<McpAppUnreachableReason | null>(null);
  const [approval, setApproval] = useState<Approval | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const restart = () => {
    setStopped(null);
    setRefusal(null);
    setRun((count) => count + 1);
  };
  const end = async () => {
    await frame.current?.teardown();
    return mounted.current;
  };
  useImperativeHandle(ref, () => ({
    reload: () =>
      void end().then((here) => {
        if (here) restart();
      }),
  }));

  function requestsFor(signal: AbortSignal) {
    const { remote } = computer;
    if (remote === null) throw new Error("The sample is not a computer.");
    let calls = 0;
    let slow: ReturnType<typeof setTimeout> | null = null;
    let asked: Approval | null = null;
    let downloading = false;
    const rested = () => {
      if (slow !== null) clearTimeout(slow);
      slow = null;
      if (mounted.current) setWaking(false);
    };
    signal.addEventListener(
      "abort",
      () => {
        rested();
        asked?.settle(false);
      },
      { once: true },
    );
    return createMcpAppRequestHandler(
      rpcOf(remote),
      { epicId: taskId, chatId: chat.id, blockId },
      {
        beginHostCall() {
          calls += 1;
          slow ??= setTimeout(() => setWaking(true), WAKING_AFTER_MS);
          let done = false;
          return () => {
            if (done) return;
            done = true;
            calls -= 1;
            if (calls === 0) rested();
          };
        },
        onReachability: setRefusal,
        askApproval: (request) =>
          new Promise((resolve) => {
            // One question at a time: a second call while one waits is denied.
            if (asked !== null) {
              resolve(false);
              return;
            }
            asked = {
              request,
              settle(allowed) {
                asked = null;
                if (mounted.current) setApproval(null);
                resolve(allowed);
              },
            };
            holdPlace();
            setApproval(asked);
          }),
        insertDraft(text) {
          insertAppMessageDraft(
            { epicId: taskId, chatId: chat.id },
            app.server,
            text,
          );
          toast({ message: "Added to your message", tone: "success" });
        },
        requestDisplayMode(wanted) {
          if (mode === "fullscreen" && wanted === "inline") navigator.back();
          return mode;
        },
        async confirmDownload(downloads) {
          if (downloading) return false;
          downloading = true;
          const confirmed = await confirmDownload(app.server, downloads);
          downloading = false;
          return confirmed;
        },
        saveFile: async (file) =>
          shareFile(await storeFile(file.name, file.bytes)),
        openLink: openInBrowser,
      },
      signal,
    );
  }

  const whole = mode === "fullscreen";
  return (
    <View style={whole ? common.fill : styles.run}>
      {waking ? (
        <Breathing active style={whole ? styles.inset : undefined}>
          <AppText kind="footnote" tone="muted">
            Waking the agent session…
          </AppText>
        </Breathing>
      ) : null}
      {refusal === null ? null : (
        <View style={whole ? styles.inset : null}>
          <AppText kind="footnote" weight="600">
            {refusals[refusal](app.server, chatNoun(nounOf(chat.kind))).title}
          </AppText>
          <AppText kind="footnote" tone="muted">
            {refusals[refusal](app.server, chatNoun(nounOf(chat.kind))).detail}
          </AppText>
        </View>
      )}
      {stopped === null ? (
        <View
          style={
            whole
              ? common.fill
              : [
                  styles.box,
                  app.prefersBorder && {
                    borderWidth: StyleSheet.hairlineWidth,
                    borderColor: colors.border,
                  },
                ]
          }
        >
          <AppFrame
            key={run}
            ref={frame}
            app={app}
            html={html}
            mode={mode}
            requestsFor={requestsFor}
            openLink={askToOpen}
            onCrashed={() => setStopped("crashed")}
            onClosed={() =>
              void end().then((here) => {
                if (here) setStopped("closed");
              })
            }
          />
        </View>
      ) : (
        <View
          style={[
            styles.stopped,
            whole && styles.inset,
            { backgroundColor: colors.card },
          ]}
        >
          <AppText kind="subhead" tone="muted" style={common.fill}>
            {stopped === "crashed"
              ? "This app stopped responding."
              : "This app closed."}
          </AppText>
          <PrimaryButton
            kind="secondary"
            label={stopped === "crashed" ? "Reload" : "Show app"}
            onPress={restart}
          />
        </View>
      )}
      {approval === null ? null : (
        <AppApproval server={app.server} approval={approval} />
      )}
    </View>
  );
}

interface Approval {
  readonly request: McpAppApprovalRequest;
  readonly settle: (allowed: boolean) => void;
}

/** The app wants to run a tool the chat's permissions want approved. */
function AppApproval({
  server,
  approval: { request, settle },
}: {
  server: string;
  approval: Approval;
}) {
  const title = request.title.trim();
  return (
    <OpenCard
      label={`Approve ${request.tool} for the ${server} app`}
      kind="Approval"
      waiting
      at={null}
      aside={null}
      footer={
        <Buttons
          main={
            <CardButton
              label="Approve"
              look="primary"
              symbol={null}
              busy={false}
              disabled={false}
              press={() => {
                commit();
                settle(true);
              }}
            />
          }
          others={
            <CardButton
              label="Deny"
              look="plain"
              symbol={null}
              busy={false}
              disabled={false}
              press={() => {
                commit();
                settle(false);
              }}
            />
          }
        />
      }
    >
      <Ask>{`Use ${request.tool}?`}</Ask>
      <Why>
        {`The ${server} app wants to run this tool.`}
        {title === "" || title === request.tool ? "" : ` ${title}`}
      </Why>
      <ScrollView nestedScrollEnabled style={styles.arguments}>
        <Mono text={argumentsText(request.args)} />
      </ScrollView>
    </OpenCard>
  );
}

function argumentsText(args: JsonObject): string {
  return JSON.stringify(args, null, 2);
}

/** The frame cannot prove a person tapped, so the whole address is shown. */
function askToOpen(url: string, signal: AbortSignal): Promise<boolean> {
  return question("Open this link?", url, "Open").then((agreed) => {
    if (!agreed || signal.aborted) return false;
    openInBrowser(url);
    return true;
  });
}

function confirmDownload(
  server: string,
  downloads: readonly McpAppDownload[],
): Promise<boolean> {
  const links = downloads.filter(({ kind }) => kind === "link").length;
  const copy = mcpAppDownloadCopy(server, downloads.length - links, links);
  return question(
    copy.title,
    [copy.description, ...downloads.map(downloadLine)].join("\n\n"),
    copy.confirm,
  );
}

/** A link's name and size are the app's own words, so its address comes first. */
function downloadLine(download: McpAppDownload): string {
  if (download.kind === "file")
    return `${download.name}\n${formatByteSize(download.bytes.byteLength)}`;
  const size =
    download.size === null
      ? "Size unknown"
      : `${formatByteSize(download.size)}, as reported by the app`;
  return `${download.url}\nNamed “${download.name}”\n${size}`;
}

function question(
  title: string,
  message: string,
  confirm: string,
): Promise<boolean> {
  return new Promise((resolve) =>
    Alert.alert(title, message, [
      { text: "Cancel", style: "cancel", onPress: () => resolve(false) },
      { text: confirm, onPress: () => resolve(true) },
    ]),
  );
}

function nounOf(
  kind: "bot" | "worker" | "thread" | undefined,
): "bot" | "agent" | "thread" | "chat" {
  return kind === "worker" ? "agent" : (kind ?? "chat");
}

const refusals: Record<
  McpAppUnreachableReason,
  (
    server: string,
    noun: string,
  ) => { readonly title: string; readonly detail: string }
> = {
  offline: (server) => ({
    title: `This app can’t reach ${server} right now`,
    detail:
      "The agent session is on a host that is offline. The app still shows its last result.",
  }),
  "not-owner": (_server, noun) => ({
    title: `Only the ${noun}’s owner can use this app`,
    detail: "The app still shows its last result.",
  }),
  "session-changed": () => ({
    title: "This app’s agent session has ended",
    detail:
      "The agent started a new session after this app ran. The app still shows its last result.",
  }),
  unsupported: () => ({
    title: "This app can’t run tools here",
    detail:
      "The agent or its host does not serve apps. The app still shows its last result.",
  }),
};

const styles = StyleSheet.create({
  row: { gap: 4, paddingVertical: 4 },
  head: { flexDirection: "row", alignItems: "center", gap: 7, minHeight: 36 },
  server: { flexShrink: 1, fontWeight: "500" },
  run: { gap: 10 },
  box: {
    height: HEIGHT,
    borderRadius: 12,
    borderCurve: "continuous",
    overflow: "hidden",
  },
  waiting: { alignItems: "center", justifyContent: "center" },
  inset: { marginHorizontal: 16, marginVertical: 8 },
  stopped: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderRadius: 12,
    borderCurve: "continuous",
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  arguments: { maxHeight: 240 },
});
