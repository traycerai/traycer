import { describe } from "vitest";
import { checkPublishedSibling } from "./landing-sibling-published.fixture";

describe("delivery to a second open window", () => {
  checkPublishedSibling("ordinary");
});
