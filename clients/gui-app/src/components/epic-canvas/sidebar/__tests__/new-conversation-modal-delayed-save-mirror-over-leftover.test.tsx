import { testDelayedSaves } from "./new-conversation-modal-delayed-save.fixture";

testDelayedSaves(
  [
    ["mirror", "retire", "save"],
    ["mirror", "save", "retire"],
  ],
  ["leftover"],
  false,
);
