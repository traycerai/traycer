import { it } from "vitest";
import { act } from "@testing-library/react";
import { installCutoff, retainReader } from "./chat-return-cutoff-support";
import { HOST_ID } from "./chat-tile-test-support";
import {
  clearHostDoorState,
  noteHostDoorState,
} from "@/stores/host/host-door-state-store";

installCutoff();

it.each([
  "membership-removed",
  "not-a-member",
  "not-admitted",
  "host-claimed",
  "nobody-signed-in",
  "older-host",
  "unrecognised-refusal",
] as const)(
  "retires on a permanent %s refusal even if cleared before render",
  async (kind) => {
    const chat = await retainReader();
    act(() => {
      noteHostDoorState({ hostId: HOST_ID, kind, detail: null });
      clearHostDoorState(HOST_ID);
    });
    chat.released();
  },
);
