import type { BrowserTab } from "./browsers";
import type { Device } from "./simulators";
import type { Terminal } from "./terminals";
import type { Skill } from "./skills";

export const sampleTerminals: Terminal[] = [
  {
    id: "shop",
    hostId: "sample",
    title: "storefront · bun",
    cwd: "~/storefront",
    status: "running",
    grid: { cols: 80, rows: 24 },
  },
  {
    id: "test",
    hostId: "sample",
    title: "Checkout tests",
    cwd: "~/storefront",
    status: "running",
    grid: { cols: 80, rows: 24 },
  },
];

export const sampleTabs: BrowserTab[] = [
  {
    hostId: "sample",
    sessionId: "store",
    tabId: "checkout",
    title: "Checkout",
    url: "https://shop.example/checkout",
    status: "ready",
    driven: true,
    isolated: false,
  },
  {
    hostId: "sample",
    sessionId: "store",
    tabId: "bag",
    title: "Shopping bag",
    url: "https://shop.example/bag",
    status: "dormant",
    driven: false,
    isolated: false,
  },
  {
    hostId: "offline",
    sessionId: "test",
    tabId: "sample",
    title: "Order summary",
    url: "https://shop.example/summary",
    status: null,
    driven: false,
    isolated: false,
  },
];

export const sampleDevices: Device[] = [
  {
    id: "phone",
    hostId: "sample",
    simulatorId: "phone",
    name: "iPhone 16",
    platform: "ios",
    version: "18.5",
    driven: true,
    idleUntil: null,
    booting: false,
    ended: null,
  },
  {
    id: "pixel",
    hostId: "sample",
    simulatorId: "pixel",
    name: "Pixel 9",
    platform: "android",
    version: "15",
    driven: false,
    idleUntil: null,
    booting: false,
    ended: "idle",
  },
];

export const sampleSkills: Skill[] = [
  { id: "review", name: "mobile-review", sha256: "", createdAt: 1 },
  { id: "copy", name: "interface-copy", sha256: "", createdAt: 2 },
];

export const sampleText: Record<string, string> = {
  review:
    "---\nname: mobile-review\ndescription: Check the checkout flow on a small screen.\n---\n# Mobile review\n\nWalk through checkout as a guest.\n\n- Enter an address with an apartment number.\n- Check the order total with the keyboard open.\n- Go back and verify the address stays filled in.",
  copy: "---\nname: interface-copy\ndescription: Write short labels and recovery messages.\n---\n# Interface copy\n\nStart with the action. Explain what changed and how to recover. Keep the message short enough for a phone.",
};
