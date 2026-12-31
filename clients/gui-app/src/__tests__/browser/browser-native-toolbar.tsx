import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { NativeBrowserToolbar } from "@/components/browser-tile/native-browser-toolbar";
import type { TileController } from "@/components/epic-canvas/renderers/tile-controller";
import { useAddressDraft } from "@/components/epic-canvas/renderers/use-address-draft";
import { normalizeBrowserAddressInput } from "@/lib/browser-view/browser-tab-display";
import { TooltipProvider } from "@/components/ui/tooltip";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { TILE } from "./browser-controller-stubs";
import "@/lib/theme-applier";
import "@/index.css";
import { createPageQueryClient } from "./page-query-client";

const queryClient = createPageQueryClient();
const runnerHost = new MockRunnerHost({
  signInUrl: "https://auth.example/sign-in",
  authnBaseUrl: "https://auth.example",
  localHost: null,
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});

const noop = (): void => undefined;

export function ToolbarFixture() {
  const [navigations, setNavigations] = useState<readonly string[]>([]);
  // The tile's own address draft, so typing, Escape and focus behave as there.
  const liveUrl = navigations.at(-1) ?? "https://example.com/";
  const draft = useAddressDraft(liveUrl, navigations.length);
  const { focusAddress } = draft;
  // The tile's Ctrl/Cmd+L reaches the controller's focusAddress the same way.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "l")
        return;
      event.preventDefault();
      focusAddress();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [focusAddress]);
  const controller: TileController = {
    ...TILE,
    url: liveUrl,
    addressValue: draft.addressValue,
    setAddressInput: draft.setAddressInput,
    focusAddress,
    onAddressChange: draft.onAddressChange,
    onAddressFocusChange: draft.onAddressFocusChange,
    onAddressRevert: draft.onAddressRevert,
    onNavigate: (event) => {
      event.preventDefault();
      const destination = normalizeBrowserAddressInput(
        draft.addressValue,
        "google",
      );
      draft.onAddressSubmitted(destination);
      setNavigations((list) => [...list, destination]);
    },
  };
  return (
    <>
      <div
        data-testid="tile"
        className="flex flex-col bg-canvas text-foreground"
      >
        <NativeBrowserToolbar
          controller={controller}
          pictureInPicture={{ disabled: false, convert: noop }}
          loading={false}
        />
      </div>
      <output data-testid="navigations">{JSON.stringify(navigations)}</output>
    </>
  );
}

const root = document.querySelector("#root");
if (root === null) throw new Error("fixture root missing");
createRoot(root).render(
  <QueryClientProvider client={queryClient}>
    <RunnerHostContext.Provider value={runnerHost}>
      <TooltipProvider>
        <ToolbarFixture />
      </TooltipProvider>
    </RunnerHostContext.Provider>
  </QueryClientProvider>,
);
