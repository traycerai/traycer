import { checkSchedules } from "./screencast-typing-places-schedule-cases";
import { describe } from "vitest";
import { accessScheduleRows } from "@/lib/browser-view/sessions/__tests__/screencast-typing-places-kit";

describe("the page receives what the person did, in the order they did it", () => {
  checkSchedules(accessScheduleRows());
});
