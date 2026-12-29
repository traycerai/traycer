import { quitWithWaitingMessages } from "./chat-tile-reconnect-send-desktop-quit-support";
import { it } from "vitest";

it("returns A above the saved Edit of B when quit precedes publication", () =>
  quitWithWaitingMessages("saved second"));
