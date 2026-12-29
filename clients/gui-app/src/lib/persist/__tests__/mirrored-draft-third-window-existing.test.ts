import { it } from "vitest";
import { lines } from "./mirrored-draft-typing.fixture";
import {
  THIRD_WINDOW_ORDERS,
  verifyThirdWindowSaveOrder,
} from "./mirrored-draft-third-window.fixture";

it.each(THIRD_WINDOW_ORDERS)(
  "keeps hello world locally when windows %i, %i, %i hear the save in turn and the last sends",
  async (a, b, c) => {
    await verifyThirdWindowSaveOrder(
      lines("hello world"),
      "hello world local",
      "hello world locally",
      [a, b, c],
    );
  },
);
