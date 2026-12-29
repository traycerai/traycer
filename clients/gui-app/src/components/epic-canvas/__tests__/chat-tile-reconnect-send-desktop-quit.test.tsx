import { quitWithWaitingMessages } from "./chat-tile-reconnect-send-desktop-quit-support";
import { it } from "vitest";

it("returns waiting messages in order before desktop quit stops accepting writes", () =>
  quitWithWaitingMessages("ordinary"));
