import { it } from "vitest";
import {
  FILLS,
  verifyFillKeptAcrossOtherChatEdit,
} from "./filled-after-send.fixture";
import { createMirroredDraftDeliveryHarness } from "./mirrored-draft-delivery-test-support";

const harness = createMirroredDraftDeliveryHarness();

const places = [
  "an app's message",
  "the draft a discarded app message gives back",
  "text a bot is opened with",
  "a draft carried from another chat",
  "the undo of a deleted draft",
  "a sandbox message given back",
  "follow-ups to a task's first message",
];

it.each(FILLS.filter(({ place }) => places.includes(place)))(
  "after a send, keeps $place through a draft change in another chat",
  async ({ fill }) => verifyFillKeptAcrossOtherChatEdit(harness, fill),
);
