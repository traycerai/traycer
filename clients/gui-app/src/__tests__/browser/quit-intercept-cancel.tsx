import { useState } from "react";
import { createRoot } from "react-dom/client";
import { QuitInterceptBridge } from "@/components/layout/bridges/quit-intercept-bridge";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import "@/index.css";

/**
 * jsdom cannot hit-test. A real click at the same pixel must be blocked
 * before Cancel and reach the button afterward. Retain a buffer across a
 * host change because a dirty live session can drain and auto-close the
 * modal, bypassing Cancel as the only non-destructive exit.
 */
const EPIC_ID = "epic-quit-cancel";
const QUIT_REQUEST_ID = "quit-probe-1";

interface QuitRequestPayload {
  readonly requestId: string;
  readonly snapshot: ReadonlyArray<{
    readonly epicId: string;
    readonly title: string;
    readonly queueSize: number;
    readonly isDirty: boolean;
  }>;
}

interface DecisionResponse {
  readonly requestId: string;
  readonly decision: string;
}

type DecisionPayload = string | DecisionResponse;

/** Intersect locally with Window to avoid adding probes to other files. */
interface ProbeWindowGlobals {
  runnerHost?: unknown;
  __probeEmitQuit?: () => void;
  __probeRetainedRows?: () => number;
}

function seedRetainedBuffer(): void {
  const registry = __getOpenEpicRegistryForTests();
  const outgoing = openStoreForTest({
    epicId: EPIC_ID,
    userId: null,
    factories: silentLaneFactories(),
    // Explicit: `null` means this suite never writes, so a write in
    // one that said so fails rather than resolving quietly.
    writeCommand: null,
  });
  outgoing.store.setState((state) => ({
    epic: { ...state.epic, title: "Rewrite the onboarding" },
    isDirty: true,
    unsyncedQueueSize: 3,
  }));
  registry.acquireMounted(EPIC_ID, () => outgoing);
  const incoming = openStoreForTest({
    epicId: EPIC_ID,
    userId: null,
    factories: silentLaneFactories(),
    // Explicit: `null` means this suite never writes, so a write in
    // one that said so fails rather than resolving quietly.
    writeCommand: null,
  });
  // The re-point. The outgoing handle is dirty, so the registry retains it with
  // its transport detached - which is what makes its row un-syncable for ever.
  registry.replaceMounted(EPIC_ID, outgoing, incoming, {
    hostStamp: "host-a",
    ownerIdentityKey: "key-a",
  });
}

function installAppLifecycle(): void {
  let quitHandler: ((request: unknown) => void) | null = null;
  // Resolve the recorder per call. Installation runs before React mounts it,
  // so capturing it here would make a response look missing.
  const record = (name: string, value: string): void => {
    const state = document.querySelector("#probe-state");
    if (state === null) throw new Error("#probe-state missing");
    state.setAttribute(name, value);
  };
  const probeWindow = window as Window & ProbeWindowGlobals;
  probeWindow.runnerHost = {
    appLifecycle: {
      setUnsyncedEditsSnapshot: () => Promise.resolve(),
      acknowledgeQuitRequest: (requestId: string) => {
        record("data-acked", requestId);
        return Promise.resolve();
      },
      respondToQuitRequest: (payload: DecisionPayload) => {
        record(
          "data-decision",
          typeof payload === "string" ? payload : payload.decision,
        );
        return Promise.resolve();
      },
      onQuitRequested: (handler: (request: unknown) => void) => {
        quitHandler = handler;
        return {
          dispose: () => {
            quitHandler = null;
          },
        };
      },
      onGetFreshUnsyncedSnapshot: () => ({ dispose: () => undefined }),
      respondFreshUnsyncedSnapshot: () => Promise.resolve(),
    },
  };
  probeWindow.__probeEmitQuit = () => {
    if (quitHandler === null) throw new Error("no quit-request subscriber");
    const request: QuitRequestPayload = {
      requestId: QUIT_REQUEST_ID,
      snapshot: [
        {
          epicId: EPIC_ID,
          title: "Rewrite the onboarding",
          queueSize: 3,
          isDirty: true,
        },
      ],
    };
    quitHandler(request);
  };
  probeWindow.__probeRetainedRows = () =>
    __getOpenEpicRegistryForTests().getUnsyncedEdits().length;
}

export function QuitInterceptCancelFixture(): React.ReactElement {
  const [appClicks, setAppClicks] = useState(0);
  return (
    <div>
      <div id="probe-state" data-app-clicks={String(appClicks)} />
      <button
        id="app-button"
        type="button"
        onClick={() => {
          setAppClicks((count) => count + 1);
        }}
      >
        A button in the app behind the modal
      </button>
      <QuitInterceptBridge />
    </div>
  );
}

seedRetainedBuffer();
const container = document.querySelector("#root");
if (container === null) throw new Error("probe root missing");
createRoot(container).render(<QuitInterceptCancelFixture />);
installAppLifecycle();
