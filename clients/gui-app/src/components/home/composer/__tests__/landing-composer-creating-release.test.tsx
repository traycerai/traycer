import { it } from "vitest";
import { sendWhileCreating } from "./landing-composer-staged-placement-fixture";

it("explains a sandbox that rested while Send was checking", ({ signal }) =>
  sendWhileCreating("rested", signal));

it("explains a stage the app let go of with no press", ({ signal }) =>
  sendWhileCreating("released", signal));
