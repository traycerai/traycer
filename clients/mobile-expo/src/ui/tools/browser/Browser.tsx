import { browserSessionsRefusal } from "@traycer-clients/shared/platform/browser-view";
import type {
  BrowserSessionInfo,
  BrowserTabInfo,
} from "@traycer/protocol/host/browser/contracts";
import {
  type ReactNode,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import {
  ActionSheetIOS,
  ActivityIndicator,
  Linking,
  StyleSheet,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { TOUCH_ACTION_LABELS } from "@/components/browser-tile/browser-touch-labels";
import { browserTabId } from "@/lib/browser-tab-identity";
import {
  nextSettledTabIdentity,
  normalizeBrowserAddressInput,
  parseHttpUrl,
  type SettledTabIdentity,
} from "@/lib/browser-view/browser-tab-display";
import { DEFAULT_BROWSER_TILE_URL } from "@/lib/browser-view/browser-tile-defaults";
import type { BrowserSessionsState } from "@/lib/browser-view/sessions/browser-sessions-coordinator";
import { handoffTokenFor } from "@/lib/browser-view/sessions/screencast-handoff-tokens";
import { hostNameFromLabel } from "@/lib/host/host-name";
import { useSettingsStore } from "@/stores/settings/settings-store";
import type { ComputerClient } from "../../../client";
import { messageOf, type Remote } from "../../../live/directory/rpc";
import { useAppearance } from "../../appearance";
import { useHosts } from "../../create/computers/placement";
import { AppText, EmptyState, type MenuItem, toast } from "../../parts";
import { useBar } from "../../shell/bar";
import { useNavigator, useStage } from "../../shell/navigator";
import { Sheet } from "../../shell/sheet";
import { useScreenActive } from "../../shell/stack";
import { connectionKey } from "../connection";
import { useLook } from "../page/look";
import { useOwner } from "../terminal/computers";
import { BrowserList } from "./BrowserList";
import { BrowserPage, type PageHandle } from "./BrowserPage";
import { AddressEditor, Controls, CONTROLS_HEIGHT } from "./Controls";
import { useChatTitles, useTabDriver } from "./drivers";
import { Elsewhere } from "./Elsewhere";
import { useInUse } from "./in-use";
import { useKeyboard } from "./keyboard";
import { KEYBOARD_BAR_HEIGHT, KeyboardBar } from "./KeyboardBar";
import type { Chrome, PageEvent, PageMenu } from "./page/protocol";
import { opensOnPhone, useOpenOnPhone } from "./on-phone";
import { PageDialog, type PageDialogFacts } from "./PageDialog";
import { PageSize } from "./PageSize";
import { onOwner, useBrowserSessions } from "./sessions";
import { StartPage } from "./StartPage";

/** A tab that exists, or an address to open in a new one. */
export type ShownTab =
  | {
      readonly hostId: string;
      readonly sessionId: string;
      /** Null shows the tab an agent is using, else the session's first. */
      readonly tabId: string | null;
    }
  | { readonly hostId: string; readonly url: string };

type OpenTab = Extract<ShownTab, { sessionId: string }>;

/** What this screen has over its page. The picture stays live under it. */
type Cover =
  | { readonly kind: "tabs" }
  | { readonly kind: "size" }
  | { readonly kind: "dialog"; readonly dialog: PageDialogFacts };

interface Shared {
  readonly computer: ComputerClient;
  readonly taskId: string;
  readonly show: (tab: ShownTab) => void;
  readonly cover: Cover | null;
  readonly setCover: (cover: Cover | null) => void;
}

/** One live browser tab, and the way to the task's others. */
export function Browser({
  computer,
  taskId,
  first,
}: {
  computer: ComputerClient;
  taskId: string;
  first: ShownTab;
}) {
  const [shown, setShown] = useState(first);
  const [cover, setCover] = useState<Cover | null>(null);
  function show(tab: ShownTab) {
    setCover(null);
    setShown(tab);
  }
  const shared: Shared = { computer, taskId, show, cover, setCover };
  return (
    <>
      {"url" in shown ? (
        <Opening {...shared} hostId={shown.hostId} url={shown.url} />
      ) : (
        <OnComputer key={shown.hostId} {...shared} shown={shown} />
      )}
      {cover?.kind === "tabs" && (
        <Sheet title="Browsers" detents="half" onClose={() => setCover(null)}>
          <BrowserList
            computer={computer}
            taskId={taskId}
            current={"url" in shown ? null : shown}
            onOpen={show}
            onNew={(hostId) => show({ hostId, url: DEFAULT_BROWSER_TILE_URL })}
          />
        </Sheet>
      )}
    </>
  );
}

function Notice({ children }: { children: ReactNode }) {
  const { colors } = useAppearance();
  return (
    <View style={[styles.notice, { backgroundColor: colors.background }]}>
      {children}
    </View>
  );
}

function Waiting({ label }: { label: string }) {
  return (
    <Notice>
      <ActivityIndicator />
      <AppText
        kind="subhead"
        tone="muted"
        accessibilityLiveRegion="polite"
        style={styles.centered}
      >
        {label}
      </AppText>
    </Notice>
  );
}

function Opening({
  computer,
  taskId,
  hostId,
  url,
  show,
}: Shared & { hostId: string; url: string }) {
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  // Read once per attempt: a reconnect must not open a second tab.
  const open = useEffectEvent((left: () => boolean) =>
    onOwner(computer, hostId, taskId, async (sessions) => {
      const opened = await sessions.openTab(null, url);
      if (left()) await sessions.closeTab(opened.sessionId, opened.tabId);
      return opened;
    }).then(
      ({ sessionId, tabId }) => {
        if (!left()) show({ hostId, sessionId, tabId });
      },
      (cause: unknown) => {
        if (!left()) setError(messageOf(cause));
      },
    ),
  );
  useEffect(() => {
    let gone = false;
    setError(null);
    void open(() => gone);
    return () => {
      gone = true;
    };
  }, [attempt]);
  useBar({ title: "New tab" });
  if (error === null) return <Waiting label="Opening browser tab…" />;
  return (
    <Notice>
      <EmptyState
        symbol="exclamationmark.triangle"
        title="Couldn't add browser."
        detail={error}
        action={{ label: "Retry", onPress: () => setAttempt((n) => n + 1) }}
      />
    </Notice>
  );
}

function OnComputer(props: Shared & { shown: OpenTab }) {
  const { computer, taskId, shown, show, cover, setCover } = props;
  const { hostId, sessionId, tabId } = shown;
  const { owner, unreachable, retry } = useOwner(computer, hostId);
  const remote = owner?.remote ?? null;
  const inFront = useScreenActive();
  const inUse = useInUse();
  const visible = inFront || (inUse && cover !== null);
  const { live, kept } = useBrowserSessions(remote, taskId, visible);
  const hosts = useHosts(computer);

  const session = kept?.items.find((item) => item.sessionId === sessionId);
  const tab =
    tabId === null
      ? (session?.tabs.find((item) => item.drivenBy.length > 0) ??
        session?.tabs[0])
      : session?.tabs.find((item) => item.tabId === tabId);
  const settle = useEffectEvent(show);
  const chosen = tab?.tabId ?? null;
  useEffect(() => {
    if (tabId === null && chosen !== null)
      settle({ hostId, sessionId, tabId: chosen });
  }, [tabId, chosen, hostId, sessionId]);

  const host = hosts.hosts.find((item) => item.hostId === hostId);
  if (remote !== null && session && tab && hosts.status !== "loading")
    return (
      <TabPage
        key={JSON.stringify([connectionKey(remote), sessionId, tab.tabId])}
        {...props}
        remote={remote}
        session={session}
        tab={tab}
        sessions={live ?? kept}
        visible={visible}
        hostName={hostNameFromLabel(host?.name ?? null, hostId)}
        hostPlatform={host?.platform ?? null}
      />
    );

  const lifecycle = live?.lifecycle;
  const ended = lifecycle === "failed" || lifecycle === "closed";
  if (unreachable || ended)
    return (
      <Notice>
        <EmptyState
          symbol="wifi.exclamationmark"
          title="Couldn't load browser tabs."
          action={{
            label: "Retry",
            onPress: unreachable ? retry : () => live?.retry(),
          }}
        />
      </Notice>
    );
  if (lifecycle === "unsupported")
    return (
      <Notice>
        <EmptyState symbol="globe" title={browserSessionsRefusal(live)} />
      </Notice>
    );
  if (live?.inventoryReady && !tab)
    return (
      <Notice>
        <EmptyState
          symbol="globe"
          title="Browser tab is no longer available."
          action={{
            label: "Browsers",
            onPress: () => setCover({ kind: "tabs" }),
          }}
        />
      </Notice>
    );
  return <Waiting label="Loading browser session…" />;
}

function useIdentity(tab: BrowserTabInfo): SettledTabIdentity {
  const [held, hold] = useState(() => nextSettledTabIdentity(null, tab));
  const next = nextSettledTabIdentity(held, tab);
  if (next.title === held.title && next.url === held.url) return held;
  hold(next);
  return next;
}

/** The page's own long-press menu, as the system's sheet. */
function useLinkMenu(
  menu: PageMenu | null,
  choose: (action: keyof typeof TOUCH_ACTION_LABELS.ios | null) => void,
) {
  const answer = useEffectEvent(choose);
  useEffect(() => {
    if (menu === null) return;
    let open = true;
    const actions =
      menu.target === "link"
        ? (["openLink", "openInNewTab", "copyLinkAddress"] as const)
        : (["openImageInNewTab", "copyImageAddress"] as const);
    ActionSheetIOS.showActionSheetWithOptions(
      {
        title: menu.address,
        options: [
          ...actions.map((action) => TOUCH_ACTION_LABELS.ios[action]),
          "Cancel",
        ],
        cancelButtonIndex: actions.length,
      },
      (index) => {
        if (!open) return;
        open = false;
        answer(actions[index] ?? null);
      },
    );
    return () => {
      if (!open) return;
      open = false;
      ActionSheetIOS.dismissActionSheet();
    };
  }, [menu]);
}

function TabPage({
  computer,
  taskId,
  show,
  cover,
  setCover,
  remote,
  session,
  tab,
  sessions,
  visible,
  hostName,
  hostPlatform,
}: Shared & {
  remote: Remote;
  session: BrowserSessionInfo;
  tab: BrowserTabInfo;
  sessions: BrowserSessionsState | null;
  visible: boolean;
  hostName: string;
  hostPlatform: string | null;
}) {
  const { hostId } = remote;
  const { sessionId } = session;
  const { tabId } = tab;
  const navigator = useNavigator();
  const stage = useStage();
  const { colors } = useAppearance();
  const { bottom } = useSafeAreaInsets();
  const look = useLook();
  const keyboard = useKeyboard();
  const engine = useSettingsStore((state) => state.browserSearchEngine);
  const identity = useIdentity(tab);
  const driver = useTabDriver(tab.drivenBy, useChatTitles(computer, taskId));
  const page = useRef<PageHandle>(null);
  const [chrome, setChrome] = useState<Chrome | null>(null);
  const [starting, setStarting] = useState(false);
  const [elsewhere, setElsewhere] = useState(false);
  const [canPaste, setCanPaste] = useState(false);
  const [menu, setMenu] = useState<PageMenu | null>(null);
  const [editing, setEditing] = useState(false);
  const [stopped, setStopped] = useState(false);
  const [options] = useState(() => ({
    epicId: taskId,
    hostId,
    hostLabel: hostName,
    hostPlatform,
    sessionId,
    tabId,
    initialUrl: tab.url,
    windowId: browserTabId(),
    instanceId: crypto.randomUUID(),
    handoffToken: handoffTokenFor({ hostId, sessionId, tabId }),
    platform: "ios" as const,
  }));
  const send = (command: Parameters<PageHandle["send"]>[0]) =>
    page.current?.send(command);

  useLinkMenu(menu, (action) =>
    send(
      action === null
        ? { type: "dismissMenu" }
        : { type: "menuAction", action },
    ),
  );

  // A native field's keyboard must not look like the page's.
  const typing = keyboard.open && !editing && cover === null;
  const covered = Math.max(
    0,
    keyboard.height + KEYBOARD_BAR_HEIGHT - CONTROLS_HEIGHT - bottom,
  );
  const pageKeyboard = typing
    ? { ...keyboard, inset: covered }
    : { open: false, transitioning: false, height: 0, inset: 0 };

  function handle(event: PageEvent) {
    switch (event.type) {
      case "chrome":
        return setChrome(event.chrome);
      case "startPage":
        return setStarting(event.shown);
      case "elsewhere":
        return setElsewhere(event.shown);
      case "canPaste":
        return setCanPaste(event.value);
      case "menu":
        return setMenu(event.menu);
      case "dialog":
        if (event.dialog !== null)
          return setCover({ kind: "dialog", dialog: event.dialog });
        if (cover?.kind === "dialog") setCover(null);
        return;
      case "newTab":
        return show({ hostId, url: DEFAULT_BROWSER_TILE_URL });
    }
  }

  async function close() {
    try {
      if (sessions === null) throw new Error("The computer is out of reach.");
      await sessions.closeTab(sessionId, tabId);
      navigator.back();
    } catch {
      toast({
        tone: "error",
        message: `Couldn't close ${identity.title}. Try again.`,
      });
    }
  }

  const openOnPhone = useOpenOnPhone(computer, taskId, remote);
  const url = chrome?.url || tab.url;
  const outside = parseHttpUrl(url);
  const more: MenuItem[] = [
    ...(openOnPhone === null || !opensOnPhone(url)
      ? []
      : [
          {
            title: "Open on this phone",
            symbol: "iphone" as const,
            onPress: () => openOnPhone(url),
          },
        ]),
    ...(outside === null
      ? []
      : [
          {
            title: "Open in default browser",
            symbol: "safari" as const,
            onPress: () =>
              void Linking.openURL(outside.href).catch(() =>
                toast({ tone: "error", message: "Couldn't open this page." }),
              ),
          },
        ]),
    ...(chrome?.viewport
      ? [
          {
            title: "Page size…",
            symbol: "aspectratio" as const,
            disabled: chrome.viewport.disabled,
            onPress: () => setCover({ kind: "size" }),
          },
        ]
      : []),
    {
      title: "Close tab",
      symbol: "xmark",
      destructive: true,
      onPress: () => void close(),
    },
  ];
  useBar({
    title: identity.title,
    right: [
      ...(driver === null
        ? []
        : [
            {
              label: driver.label,
              symbol: "cpu" as const,
              onPress: () =>
                navigator.openChatId(
                  stage.task?.id === taskId
                    ? stage.task
                    : { id: taskId, title: "" },
                  driver.chat.id,
                  null,
                ),
            },
          ]),
      { label: "More", symbol: "ellipsis", menu: more },
    ],
  });

  if (stopped)
    return (
      <Notice>
        <EmptyState
          symbol="exclamationmark.triangle"
          title="Couldn't show this page."
          action={{ label: "Retry", onPress: () => setStopped(false) }}
        />
      </Notice>
    );
  return (
    <View style={[styles.screen, { backgroundColor: colors.background }]}>
      <View style={styles.screen}>
        <BrowserPage
          ref={page}
          client={remote.streamClient}
          options={options}
          look={look}
          sessions={sessions}
          visible={visible}
          keyboard={pageKeyboard}
          label={identity.title}
          onFailed={() => setStopped(true)}
          onEvent={handle}
        />
        {starting && (
          <StartPage
            remote={remote}
            computerName={hostName}
            taskId={taskId}
            active={visible}
            onOpen={(address) => send({ type: "navigate", url: address })}
          />
        )}
        {elsewhere && (
          <Elsewhere
            sessionId={sessionId}
            tabId={tabId}
            placement={tab.nativePlacement}
            reopen={sessions?.reopenTabHere ?? null}
          />
        )}
      </View>
      <Controls
        chrome={chrome}
        inset={bottom}
        onBack={() => send({ type: "back" })}
        onForward={() => send({ type: "forward" })}
        onReload={() => send({ type: "reload" })}
        onAddress={() => setEditing(true)}
        onTabs={() => setCover({ kind: "tabs" })}
      />
      {typing && !keyboard.transitioning && (
        <KeyboardBar
          bottom={keyboard.height}
          onPaste={canPaste ? () => send({ type: "paste" }) : null}
          onHide={() => page.current?.hideKeyboard()}
        />
      )}
      {editing && (
        <AddressEditor
          initial={chrome?.address ?? ""}
          keyboardHeight={keyboard.height}
          onCancel={() => setEditing(false)}
          onSubmit={(text) => {
            setEditing(false);
            const address = normalizeBrowserAddressInput(text, engine);
            if (address) send({ type: "navigate", url: address });
          }}
        />
      )}
      {cover?.kind === "dialog" && (
        <PageDialog
          key={cover.dialog.generation}
          dialog={cover.dialog}
          answer={(accept, text) => {
            setCover(null);
            send({
              type: "answerDialog",
              generation: cover.dialog.generation,
              accept,
              text,
            });
          }}
        />
      )}
      {cover?.kind === "size" && chrome?.viewport && (
        <Sheet title="Page size" detents="half" onClose={() => setCover(null)}>
          <PageSize
            viewport={chrome.viewport}
            onFit={() => send({ type: "fit" })}
            onResize={(size) => send({ type: "resize", size })}
          />
        </Sheet>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  notice: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
    padding: 24,
  },
  centered: { textAlign: "center" },
});
