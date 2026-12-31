import { it } from "vitest";
import { sendWhileCreating } from "./landing-composer-staged-placement-fixture";
// Transform the composer at collection. Each case loads fresh stores after installing the desktop bridge.
import "../landing-composer";

it("answers Send while creating when saved run settings change", ({ signal }) =>
  sendWhileCreating("settings", signal));

it("answers Send while creating when the permission pick changes", ({
  signal,
}) => sendWhileCreating("permission", signal));

it("answers Send while creating when the saved account changes", ({ signal }) =>
  sendWhileCreating("account", signal));

it("answers Send while creating when the window pin clears on the same computer", ({
  signal,
}) => sendWhileCreating("pin", signal));
