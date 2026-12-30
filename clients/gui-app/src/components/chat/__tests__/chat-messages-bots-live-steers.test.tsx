import { describe } from "vitest";
import { checkSteerSplit } from "./chat-messages-bots-store-helpers";

describe("the bots view over the session store", () => {
  checkSteerSplit("live");
});
