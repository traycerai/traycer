import {
  createRootRoute,
  createRouter,
  createMemoryHistory,
  RouterContextProvider,
} from "@tanstack/react-router";
import type { ReactNode } from "react";

type Wrapper = (props: { readonly children: ReactNode }) => ReactNode;

export function withRouter({
  Wrapper,
}: {
  readonly Wrapper: Wrapper;
}): Wrapper {
  const router = createRouter({
    routeTree: createRootRoute(),
    history: createMemoryHistory(),
  });
  return function Page({ children }) {
    return (
      <RouterContextProvider router={router}>
        <Wrapper>{children}</Wrapper>
      </RouterContextProvider>
    );
  };
}
