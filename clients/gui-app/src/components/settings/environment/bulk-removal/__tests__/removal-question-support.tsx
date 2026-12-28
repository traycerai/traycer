import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, vi } from "vitest";
import { BotRemovalQuestion } from "../../bot-removal-question";
import type { ConnectorUse } from "../../connector-list-model";
import type { UseServiceBulkRemoval } from "../types";

export function openQuestion(
  service: string,
  usedBy: ConnectorUse,
  useRemoval: UseServiceBulkRemoval,
  wrapper: (props: { readonly children: ReactNode }) => ReactNode,
) {
  const result = vi.fn();
  const question = () => (
    <BotRemovalQuestion
      useRemoval={useRemoval}
      service={service}
      usedBy={usedBy}
      bots={usedBy.bots}
      tasks={new Map()}
      now={Date.now()}
      onStart={() => undefined}
      onClose={() => undefined}
      onResult={result}
    />
  );
  const view = render(question(), { wrapper });
  return {
    refresh: () => view.rerender(question()),
    close: view.unmount,
    confirm: async (failures: ReadonlyMap<string, string>) => {
      const remove = await screen.findByRole("button", { name: "Remove" });
      await waitFor(() => expect(remove.hasAttribute("disabled")).toBe(false));
      fireEvent.click(remove);
      await waitFor(() => expect(result).toHaveBeenCalledWith(failures));
    },
  };
}
