import { createContext } from "react";

export type SubscribeImageRetry = (retry: () => void) => () => void;

export const ArtifactImageRetryContext = createContext<SubscribeImageRetry>(
  () => () => {},
);
