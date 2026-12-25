import { useMemo, useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  BrowserPeekTile,
  type BrowserPeekCompleteMeaning,
  type BrowserPeekNode,
} from "@/components/browser-tile/browser-peek-tile";
import {
  BrowserTileRebuildContext,
  useBrowserTileRebuild,
} from "@/components/browser-tile/browser-tile-rebuild";
import { recordHandoffToken } from "@/lib/browser-view/sessions/screencast-handoff-tokens";
import {
  setMobileApp,
  setMobileAppPlatform,
  setPhoneLayoutOnly,
} from "@/lib/mobile-app";
import { setNativeKeyboardSnapshot } from "@/lib/native-keyboard";
import { useValue, visible } from "../../page/host";
import { mountPage } from "../../page/mount";
import { onCommand, options, post, sessions } from "./bridge";
import type { SessionsFacts } from "./protocol";

setMobileApp(true);
setPhoneLayoutOnly(true);
setMobileAppPlatform(options.platform);
if (options.handoffToken !== null)
  recordHandoffToken(options, options.handoffToken);

onCommand((command) => {
  if (command.type === "handoff") recordHandoffToken(options, command.token);
  else if (command.type === "keyboard") {
    const { open, transitioning, height, inset } = command.keyboard;
    // Readers take the inset when the state below changes.
    document.documentElement.style.setProperty(
      "--keyboard-inset",
      `${inset}px`,
    );
    setNativeKeyboardSnapshot({ open, transitioning }, height);
  }
});

interface Shown {
  readonly node: BrowserPeekNode;
  readonly completeMeans: BrowserPeekCompleteMeaning;
}

function shownTab(facts: SessionsFacts | null): Shown | null {
  const session = facts?.inventoryReady ? facts.session : null;
  const tab = session?.tabs.find((item) => item.tabId === options.tabId);
  if (!session || !tab) return null;
  return {
    node: {
      instanceId: options.instanceId,
      hostId: options.hostId,
      sessionId: options.sessionId,
      tabId: options.tabId,
      initialUrl: tab.url,
      runtimeRevision: session.runtime.revision,
    },
    // This phone never holds a tab as a window of its own.
    completeMeans:
      session.runtime.kind === "electron" ? "native-elsewhere" : "ended",
  };
}

function Page() {
  const facts = useValue(sessions);
  const onScreen = useValue(visible);
  const current = useMemo(() => shownTab(facts), [facts]);
  const loss = !facts?.inventoryReady;
  const [retained, setRetained] = useState<Shown | null>(null);
  if (!loss && current !== retained) setRetained(current);
  const shown = loss ? retained : current;
  const rebuild = useBrowserTileRebuild({
    activation: String(onScreen),
    shown: !loss && current !== null,
    loss,
  });
  const scope = useMemo(
    () => ({ kind: "epic" as const, epicId: options.epicId }),
    [],
  );
  if (shown === null) return null;
  return (
    <BrowserTileRebuildContext.Provider value={rebuild}>
      <BrowserPeekTile
        scope={scope}
        node={shown.node}
        visible={onScreen}
        hostUnreachable={loss}
        onConvertToPip={null}
        onRequestNewTab={() => post({ type: "newTab" })}
        onRequestCloseTab={null}
        completeMeans={shown.completeMeans}
      />
    </BrowserTileRebuildContext.Provider>
  );
}

mountPage(
  <QueryClientProvider client={new QueryClient()}>
    <Page />
  </QueryClientProvider>,
);
