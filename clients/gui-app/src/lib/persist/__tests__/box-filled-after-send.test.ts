import { it } from "vitest";
import {
  FILLS,
  verifyFillKeptAcrossOtherChatEdit,
} from "./filled-after-send.fixture";
import { createMirroredDraftDeliveryHarness } from "./mirrored-draft-delivery-test-support";

const harness = createMirroredDraftDeliveryHarness();

const places = [
  "typed text",
  "a waiting message opened with its pencil",
  "a quote",
  "a terminal quote",
  "an artifact quote",
  "an artifact mention",
  "an annotation",
  "annotations given back",
];

it.each(FILLS.filter(({ place }) => places.includes(place)))(
  "after a send, keeps $place through a draft change in another chat",
  async ({ fill }) => verifyFillKeptAcrossOtherChatEdit(harness, fill),
);
