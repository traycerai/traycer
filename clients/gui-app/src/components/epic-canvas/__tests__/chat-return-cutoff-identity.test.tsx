import { it, expect, vi } from "vitest";
import { act } from "@testing-library/react";
import {
  required,
  installCutoff,
  retainReader,
} from "./chat-return-cutoff-support";
import { useAuthStore } from "@/stores/auth/auth-store";
import * as viewer from "@/stores/auth/viewer-generation";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { EPIC_ID } from "./chat-tile-test-support";
installCutoff();
it.each(["sign-out", "viewer", "profile", "task"] as const)(
  "retires on %s loss followed by immediate restoration",
  async (reason) => {
    const chat = await retainReader();
    const auth = useAuthStore.getState();
    act(() => {
      switch (reason) {
        case "sign-out":
          useAuthStore.setState({ status: "signed-out" });
          break;
        case "profile":
          useAuthStore.setState({
            profile: { ...required(auth.profile), userId: "another" },
          });
          break;
        case "viewer":
          useAuthStore.setState({
            contextMetadata: {
              ...required(auth.contextMetadata),
              userId: "another",
            },
          });
          break;
        case "task": {
          const task = required(getOpenEpicRegistry().peek(EPIC_ID)).store;
          task.setState({ accessLost: true });
          task.setState({ accessLost: false });
          break;
        }
      }
      useAuthStore.setState(auth);
    });
    chat.released();
  },
);

it.each(["profile", "generation"] as const)(
  "a transient %s discrepancy retires the reader before the next render",
  async (signal) => {
    const chat = await retainReader();
    const auth = useAuthStore.getState();
    const generation = viewer.currentViewerGeneration();
    // Publishing a new account also tears down the session. Change one
    // reading during delivery without changing the mounted account.
    act(() => {
      const changed =
        signal === "profile"
          ? vi.spyOn(useAuthStore, "getState").mockReturnValue({
              ...auth,
              profile: { ...required(auth.profile), userId: "another" },
            })
          : vi
              .spyOn(viewer, "currentViewerGeneration")
              .mockReturnValue(generation + 1);
      try {
        useAuthStore.setState({});
      } finally {
        changed.mockRestore();
      }
      useAuthStore.setState({});
    });
    expect(viewer.currentViewerGeneration()).toBe(generation);
    expect(useAuthStore.getState().profile).toBe(auth.profile);
    chat.released();
  },
);
