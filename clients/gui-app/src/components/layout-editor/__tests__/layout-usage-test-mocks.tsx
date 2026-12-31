/**
 * The watched computer's reads behind the shared Layout form, for a suite
 * about what the form draws: the usage providers listed, nothing read from
 * them, and no host runtime stood up. The limits control is tested where it
 * lives (`provider-limits-choose.test.tsx`). Imported first by each suite, so
 * the mocks are in place when the form loads.
 */
import type { ReactNode } from "react";
import { vi } from "vitest";
import { USAGE_PROVIDER_IDS } from "@/lib/layout/layout-arrangement";

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => null,
}));

vi.mock(
  "@/components/layout-editor/inspector/provider-limit-windows",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/layout-editor/inspector/provider-limit-windows")
    >()),
    ProviderLimitWindowsReader: (props: {
      readonly children: (limits: {
        windows: ReadonlyArray<never>;
        drawnKeys: ReadonlyArray<never>;
      }) => ReactNode;
    }) => props.children({ windows: [], drawnKeys: [] }),
    LayoutUsageProvider: (props: { readonly children: ReactNode }) =>
      props.children,
  }),
);

vi.mock(
  "@/components/layout-editor/inspector/use-layout-usage",
  async (importOriginal) => {
    const original =
      await importOriginal<
        typeof import("@/components/layout-editor/inspector/use-layout-usage")
      >();
    return {
      ...original,
      useLayoutUsage: () => ({
        ...original.EMPTY_USAGE,
        providerIds: USAGE_PROVIDER_IDS,
        cluster: { kind: "no-providers" as const },
        hostName: "the watched host",
      }),
    };
  },
);
