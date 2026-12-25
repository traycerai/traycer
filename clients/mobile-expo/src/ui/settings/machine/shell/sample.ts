import type { HostOverrideRow } from "@traycer-clients/shared/environment/host-overrides";
import { itemAt, itemRow, type ItemsSource } from "./items";

const os = "any";

/** Sample mode saves to this phone's memory only. */
export function sampleItems(environmentId: string): ItemsSource {
  let items =
    environmentId === "personal"
      ? [
          itemRow(
            { kind: "variable", key: "NODE_ENV", os },
            { value: "development" },
            1,
          ),
          itemRow(
            { kind: "variable", key: "EDITOR", os },
            { value: "nvim" },
            1,
          ),
          itemRow(
            { kind: "variable", key: "HTTP_PROXY", os: "linux" },
            { value: null },
            1,
          ),
          itemRow(
            { kind: "shell", key: "shell", os },
            { path: "/bin/zsh", args: ["-i", "-l"] },
            1,
          ),
        ]
      : [];
  return {
    read: async () => items,
    async write({ address, value, revision }) {
      const row = itemAt(items, address);
      const next = (revision ?? 0) + 1;
      items = items.filter((item) => item !== row);
      if (value !== null) items = [...items, itemRow(address, value, next)];
      return { outcome: "saved", revision: value === null ? null : next };
    },
  };
}

export function sampleOverrides(hostId: string): readonly HostOverrideRow[] {
  return [
    {
      hostId,
      kind: "variable",
      key: "NODE_ENV",
      value: { value: "production" },
      revision: "1",
      updatedAt: new Date(0).toISOString(),
    },
  ];
}
