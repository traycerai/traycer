import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { mountWriteGateFleet } from "@/lib/host/test-support/write-gate-fleet";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";

import {
  SET_CHAT_SHARING_DEFAULT_METHOD,
  SET_CLOUD_CHAT_VISIBILITY_METHOD,
  useChatSharingDefaultSupported,
  useCloudChatVisibilitySupport,
} from "@/hooks/epic/use-chat-sharing-support";

const SESSION_HOST_ID = "epic-session-host-sharing";
let sessionHandle: OpenedStoreForTest;

function SessionWrapper(props: { readonly children: ReactNode }): ReactNode {
  return createElement(
    EpicSessionContext.Provider,
    { value: sessionHandle },
    props.children,
  );
}

beforeEach(() => {
  resetNegotiatedManifests();
  sessionHandle = openStoreForTest({
    epicId: "epic-sharing-support-test",
    userId: null,
    factories: silentLaneFactories(),
    // Explicit: `null` means this suite never writes, so a write in
    // one that said so fails rather than resolving quietly.
    writeCommand: null,
  });
  handleHostIds.set(sessionHandle, SESSION_HOST_ID);
});

afterEach(() => {
  cleanup();
  handleHostIds.delete(sessionHandle);
  sessionHandle.dispose();
  resetNegotiatedManifests();
});

describe("chat sharing capability routing", () => {
  it("checks per-chat visibility support against the Epic session host", () => {
    recordNegotiatedHostMethods("unrelated-default-host", []);
    recordNegotiatedHostMethods(SESSION_HOST_ID, [
      SET_CLOUD_CHAT_VISIBILITY_METHOD,
    ]);

    const { result } = renderHook(() => useCloudChatVisibilitySupport(), {
      wrapper: SessionWrapper,
    });

    expect(result.current).toBe("available");
  });

  it("hides the per-chat affordance when the session host does not advertise it", () => {
    recordNegotiatedHostMethods("unrelated-default-host", [
      SET_CLOUD_CHAT_VISIBILITY_METHOD,
    ]);
    recordNegotiatedHostMethods(SESSION_HOST_ID, []);

    const { result } = renderHook(() => useCloudChatVisibilitySupport(), {
      wrapper: SessionWrapper,
    });

    expect(result.current).toBe("hidden");
  });

  it("shows the per-chat affordance disabled while Traycer cloud serves and the session host does not advertise it", () => {
    recordNegotiatedHostMethods(SESSION_HOST_ID, []);
    mountWriteGateFleet({ servedBy: "cloud", computers: {} });

    const { result } = renderHook(() => useCloudChatVisibilitySupport(), {
      wrapper: SessionWrapper,
    });

    expect(result.current).toBe("disabled");
  });

  it("offers the per-chat affordance when the session host advertises it, whoever serves", () => {
    recordNegotiatedHostMethods(SESSION_HOST_ID, [
      SET_CLOUD_CHAT_VISIBILITY_METHOD,
    ]);
    mountWriteGateFleet({ servedBy: "cloud", computers: {} });

    const { result } = renderHook(() => useCloudChatVisibilitySupport(), {
      wrapper: SessionWrapper,
    });

    expect(result.current).toBe("available");
  });

  it("checks master-toggle support against the Epic session host", () => {
    recordNegotiatedHostMethods(SESSION_HOST_ID, [
      SET_CHAT_SHARING_DEFAULT_METHOD,
    ]);

    const { result } = renderHook(() => useChatSharingDefaultSupported(), {
      wrapper: SessionWrapper,
    });

    expect(result.current).toBe(true);
  });

  it("fails closed until the session host negotiates", () => {
    const visibility = renderHook(() => useCloudChatVisibilitySupport(), {
      wrapper: SessionWrapper,
    });
    const sharingDefault = renderHook(() => useChatSharingDefaultSupported(), {
      wrapper: SessionWrapper,
    });

    expect(visibility.result.current).toBe("hidden");
    expect(sharingDefault.result.current).toBe(false);
  });
});
