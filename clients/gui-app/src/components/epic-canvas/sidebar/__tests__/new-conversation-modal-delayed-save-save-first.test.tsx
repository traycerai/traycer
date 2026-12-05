import { testDelayedSaves } from "./new-conversation-modal-delayed-save.fixture";

testDelayedSaves(
  [
    ["save", "mirror", "retire"],
    ["save", "retire", "mirror"],
  ],
  ["empty", "leftover"],
  false,
);
