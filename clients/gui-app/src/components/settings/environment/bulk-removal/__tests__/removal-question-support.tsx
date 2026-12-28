import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, vi } from "vitest";
import { removals } from "../registry";
import type { ConnectorUse } from "../../connector-list-model";

export function openQuestion(
  service: string,
  usedBy: ConnectorUse,
  wrapper: (props: { readonly children: ReactNode }) => ReactNode,
) {
  const Question = removals[service.toLowerCase()];
  if (!Question) throw new Error("No removal question for " + service);
  const result = vi.fn();
  const question = () => (
    <Question
      open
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
