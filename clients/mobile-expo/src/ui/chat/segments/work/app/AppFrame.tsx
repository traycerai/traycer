import type { ToolCallMcpAppStamp } from "@traycer/protocol/persistence/epic/content-blocks";
import {
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ComponentRef,
  type Ref,
} from "react";
import { WebView } from "react-native-webview";
import {
  SandboxBridgeHost,
  type SandboxAppRequestHandler,
  type SandboxDisplayMode,
  type SandboxHostContext,
} from "@/lib/sandbox/bridge-host";
import { mcpAppContentPolicy } from "@/lib/sandbox/mcp-csp";
import { common } from "../../../../appearance";
import { useSandboxTheme } from "../../../../resources/artifacts/viewer/theme";
import { appPage, deliver, frameEvent, mayLoad } from "./page";

export interface AppFrameRef {
  /** Asks the app to finish, for two seconds at most, and ends it. */
  teardown(): Promise<void>;
}

/**
 * One run of an MCP App. The page inside is replaced, never reloaded: a new
 * run is a new `key`.
 */
export function AppFrame({
  app,
  html,
  mode,
  requestsFor,
  openLink,
  onCrashed,
  onClosed,
  ref,
}: {
  app: ToolCallMcpAppStamp;
  html: string;
  mode: SandboxDisplayMode;
  /** The app's requests, which stop acting once `signal` ends. */
  requestsFor: (signal: AbortSignal) => SandboxAppRequestHandler;
  openLink: (url: string, signal: AbortSignal) => Promise<boolean>;
  onCrashed: () => void;
  /** The app asked to be closed. */
  onClosed: () => void;
  ref: Ref<AppFrameRef>;
}) {
  const web = useRef<ComponentRef<typeof WebView>>(null);
  const bridge = useRef<SandboxBridgeHost | null>(null);
  const theme = useSandboxTheme();
  const context = useMemo<SandboxHostContext>(
    () => ({
      theme: theme.colorScheme,
      styles: { variables: theme.variables },
      displayMode: mode,
      availableDisplayModes: [mode],
      platform: "mobile",
    }),
    [mode, theme],
  );
  const [source] = useState(() => ({
    html: appPage(
      `${app.server} · ${app.tool}`,
      app.permissions.includes("clipboard-write"),
    ),
  }));

  const crashed = useEffectEvent(onCrashed);
  const start = useEffectEvent((lifetime: AbortController) => {
    const policy = mcpAppContentPolicy(app.csp);
    if (policy.kind === "invalid") {
      onCrashed();
      return null;
    }
    return new SandboxBridgeHost({
      document: {
        kind: "loader",
        nonce: crypto.randomUUID(),
        resource: {
          html,
          kind: "app",
          networkPolicy: "https-only",
          csp: policy.policy,
          permissions: app.permissions.filter(
            (permission) => permission === "clipboard-write",
          ),
          theme: { ...theme, appliesToRoot: false, background: null },
          forwardedShortcuts: [],
        },
      },
      hostContext: context,
      hostVersion: "ios",
      post: (message) => web.current?.injectJavaScript(deliver(message)),
      appRequests: requestsFor(lifetime.signal),
      events: {
        onStatus(status) {
          if (status === "crashed" || status === "disposed") lifetime.abort();
          if (status === "crashed") crashed();
        },
        onOpenLink: (url) => openLink(url, lifetime.signal),
        onRequestTeardown: onClosed,
        onSize: ignore,
        onShortcut: ignore,
        onScrollGesture: ignore,
        onWheel: ignore,
      },
    });
  });
  useEffect(() => {
    const lifetime = new AbortController();
    const started = start(lifetime);
    bridge.current = started;
    started?.notify("ui/notifications/tool-input", {
      arguments: app.toolInput,
    });
    started?.notify("ui/notifications/tool-result", app.toolResult);
    return () => {
      lifetime.abort();
      started?.dispose();
      bridge.current = null;
    };
  }, [app]);
  useEffect(() => bridge.current?.updateHostContext(context), [context]);
  useImperativeHandle(
    ref,
    () => ({ teardown: async () => bridge.current?.teardown() }),
    [],
  );

  return (
    <WebView
      ref={web}
      accessibilityLabel={`${app.server} app`}
      source={source}
      incognito
      originWhitelist={["*"]}
      onShouldStartLoadWithRequest={({ url, isTopFrame }) =>
        mayLoad(url, isTopFrame, app.csp?.frameDomains ?? [])
      }
      onMessage={({ nativeEvent }) => {
        const event = frameEvent(nativeEvent.data);
        if (event?.kind === "load") bridge.current?.frameLoaded();
        else if (event?.kind === "message") bridge.current?.receive(event.data);
      }}
      onContentProcessDidTerminate={onCrashed}
      setSupportMultipleWindows={false}
      mediaCapturePermissionGrantType="deny"
      allowsInlineMediaPlayback
      allowsLinkPreview={false}
      dataDetectorTypes="none"
      style={[common.fill, { backgroundColor: "transparent" }]}
    />
  );
}

const ignore = () => undefined;
