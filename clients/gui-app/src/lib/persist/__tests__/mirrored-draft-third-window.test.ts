import { it } from "vitest";
import {
  verifyThirdWindowSaveOrder,
  THIRD_WINDOW_ORDERS,
} from "./mirrored-draft-third-window.fixture";

it.each(THIRD_WINDOW_ORDERS)(
  "keeps helloworld when windows %i, %i, %i hear the save in turn and the last sends",
  async (a, b, c) => {
    await verifyThirdWindowSaveOrder(null, "hello", "helloworld", [a, b, c]);
  },
);
