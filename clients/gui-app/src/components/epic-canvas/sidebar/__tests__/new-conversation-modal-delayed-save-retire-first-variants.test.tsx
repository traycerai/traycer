import { testDelayedSaves } from "./new-conversation-modal-delayed-save.fixture";

testDelayedSaves(
  [
    ["retire", "save", "mirror"],
    ["retire", "mirror", "save"],
  ],
  ["leftover"],
  false,
);
