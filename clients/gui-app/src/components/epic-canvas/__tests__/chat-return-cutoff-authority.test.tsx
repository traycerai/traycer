import { it } from "vitest";
import { act } from "@testing-library/react";
import { installCutoff, retainReader } from "./chat-return-cutoff-support";

import {
  clearHostDoorState,
  noteHostDoorState,
} from "@/stores/host/host-door-state-store";
import { HOST_ID } from "./chat-tile-test-support";
installCutoff();
it.each(["lease", "removal", "authority", "door"] as const)(
  "retires on transient %s change even within one commit",
  async (reason) => {
    const chat = await retainReader();
    const { authority } = chat;
    act(() => {
      switch (reason) {
        case "lease":
          authority.reattach("selection-first");
          break;
        case "removal":
          authority.removeLocalRegistration();
          authority.publishRegistry([HOST_ID]);
          break;
        case "authority":
          authority.reattach("snapshot");
          break;
        case "door":
          noteHostDoorState({
            hostId: HOST_ID,
            kind: "membership-removed",
            detail: null,
          });
          clearHostDoorState(HOST_ID);
          break;
      }
    });
    chat.released();
  },
);
