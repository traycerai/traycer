import { act, cleanup, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { openStoreForTestAtHost } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { useMigrationLesson } from "../use-migration-lesson";

const HOST_ID = "lesson-host";

describe("useMigrationLesson", () => {
  afterEach(() => {
    cleanup();
    resetNegotiatedManifests();
  });

  it("shows a stored word only after this host's handshake serves close", () => {
    const handle = openStoreForTestAtHost(
      {
        epicId: "lesson-epic",
        userId: null,
        factories: silentLaneFactories(),
        writeCommand: null,
      },
      HOST_ID,
    );
    handleHostIds.set(handle, HOST_ID);
    handle.store.setState({
      lesson: {
        state: "due",
        migratedAt: 42,
        hideForOtherTasks: "unset",
      },
    });
    const wrapper = ({ children }: { readonly children: ReactNode }) =>
      createElement(EpicSessionContext.Provider, { value: handle }, children);
    const hook = renderHook(useMigrationLesson, { wrapper });
    expect(hook.result.current).toBeNull();

    act(() => {
      recordNegotiatedHostManifest(HOST_ID, {});
    });
    expect(hook.result.current).toBeNull();

    act(() => {
      recordNegotiatedHostManifest(HOST_ID, {
        "epic.closeMigrationLesson": { major: 1, minor: 0 },
      });
    });
    expect(hook.result.current).toEqual({
      state: "due",
      migratedAt: 42,
      hideForOtherTasks: "unset",
    });

    act(() => {
      recordNegotiatedHostManifest(HOST_ID, {});
    });
    expect(hook.result.current).toBeNull();
    handle.dispose();
  });
});
