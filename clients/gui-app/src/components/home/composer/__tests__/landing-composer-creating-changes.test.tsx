import { it } from "vitest";
import { sendWhileCreating } from "./landing-composer-staged-placement-fixture";
// Transform the composer at collection. Each case loads fresh stores after installing the desktop bridge.
import "../landing-composer";

it("does not send saved run settings changed after the press", ({ signal }) =>
  sendWhileCreating("settings", signal));

it("does not send a permission picked after the press", ({ signal }) =>
  sendWhileCreating("permission", signal));

it("does not send a saved account changed after the press", ({ signal }) =>
  sendWhileCreating("account", signal));

it("answers Send while creating when the window pin clears on the same computer", ({
  signal,
}) => sendWhileCreating("pin", signal));

it("sends through a model catalog correction the person did not make", ({
  signal,
}) => sendWhileCreating("catalog", signal));
