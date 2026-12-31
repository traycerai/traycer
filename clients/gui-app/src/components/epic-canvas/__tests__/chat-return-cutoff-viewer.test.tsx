import { it, expect, vi } from "vitest";
import { act } from "@testing-library/react";
import {
  required,
  installCutoff,
  retainReader,
} from "./chat-return-cutoff-support";
import { useAuthStore } from "@/stores/auth/auth-store";
import * as viewer from "@/stores/auth/viewer-generation";

installCutoff();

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
