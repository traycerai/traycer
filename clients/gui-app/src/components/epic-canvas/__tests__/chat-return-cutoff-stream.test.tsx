import { it } from "vitest";
import { act } from "@testing-library/react";
import {
  required,
  installCutoff,
  retainReader,
} from "./chat-return-cutoff-support";
installCutoff();
it.each([
  "closed",
  "stale",
  "denied",
  "owner",
  "epoch",
  "grant",
  "mismatch",
] as const)(
  "a %s baseline retires even if immediately restored",
  async (reason) => {
    const chat = await retainReader();
    const { store } = chat.handle;
    const old = store.getState();
    act(() => {
      switch (reason) {
        case "closed":
          store.setState({ connectionStatus: "closed" });
          break;
        case "stale":
          store.setState({ transcriptBaselineEpoch: old.connectionEpoch - 1 });
          break;
        case "denied":
          store.setState({
            accessVerdict: { kind: "refused", code: "not-owner" },
          });
          break;
        case "owner":
          store.setState({
            access: { ...required(old.access), ownerUserId: "different" },
          });
          break;
        case "grant":
          store.setState({ accessVerdictEpoch: old.connectionEpoch - 1 });
          break;
        case "mismatch":
          store.setState({ poolChatIdentityMismatch: true });
          break;
        case "epoch":
          store.setState({
            connectionEpoch: old.connectionEpoch + 1,
            transcriptBaselineEpoch: old.connectionEpoch + 1,
            accessVerdictEpoch: old.connectionEpoch + 1,
          });
          break;
      }
      store.setState(old);
    });
    chat.released();
  },
);
