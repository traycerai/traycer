import { expect, it } from "vitest";
import { orderHosts } from "../startup";

it("tries the preferred host first and orders remaining hosts by id", () => {
  const a = { hostId: "a", name: "Studio" };
  const b = { hostId: "b", name: "Laptop" };
  const c = { hostId: "c", name: "Desktop" };
  const hosts = [c, b, a] as const;
  expect(orderHosts(hosts, b.hostId)).toEqual([b, a, c]);
  expect(orderHosts(hosts, "offline")).toEqual([a, b, c]);
  expect(orderHosts(hosts, null)).toEqual([a, b, c]);
});
