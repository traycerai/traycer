import { quitWithWaitingMessages } from "./chat-tile-reconnect-send-desktop-quit-support";
import { it } from "vitest";

it("retires both saved takes at quit when restore and read replies are lost", () =>
  quitWithWaitingMessages("lost quit replies"));
