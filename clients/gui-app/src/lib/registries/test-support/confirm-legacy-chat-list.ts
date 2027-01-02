import { act } from "@testing-library/react";
import { onTestFinished } from "vitest";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";

export function confirmLegacyChatList(epicId: string): void {
  const handle = __getOpenEpicRegistryForTests().peek(epicId);
  if (handle === null) throw new Error("the session did not open");
  onTestFinished(() => resetNegotiatedManifests());
  act(() => {
    recordNegotiatedHostManifest(handle.hostId, {});
    const state = handle.store.getState();
    state.noteChatRecordListCycle(state.statusCycle);
    state.markChatRecordListAuthoritative();
  });
}
