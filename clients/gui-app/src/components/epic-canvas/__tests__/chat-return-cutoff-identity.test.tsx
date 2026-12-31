import { it } from "vitest";
import { act } from "@testing-library/react";
import {
  required,
  installCutoff,
  retainReader,
} from "./chat-return-cutoff-support";
import { useAuthStore } from "@/stores/auth/auth-store";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { EPIC_ID } from "./chat-tile-test-support";
installCutoff();
it.each(["sign-out", "viewer", "principal", "task"] as const)(
  "retires on %s loss followed by immediate restoration",
  async (reason) => {
    const chat = await retainReader();
    const auth = useAuthStore.getState();
    act(() => {
      switch (reason) {
        case "sign-out":
          useAuthStore.setState({ status: "signed-out" });
          break;
        case "viewer":
          useAuthStore.setState({
            contextMetadata: {
              ...required(auth.contextMetadata),
              userId: "another",
            },
          });
          break;
        case "principal":
          useAuthStore.setState({
            profile: { ...required(auth.profile), userId: "another" },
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
