import { useIsMarkdownStreaming } from "@tailmark/react";
import { createContext, useContext } from "react";

export const TraycerMarkdownStreamingContext = createContext<boolean | null>(
  null,
);

export function useIsTraycerMarkdownStreaming(): boolean {
  const traycerStreaming = useContext(TraycerMarkdownStreamingContext);
  const tailmarkStreaming = useIsMarkdownStreaming();
  return traycerStreaming ?? tailmarkStreaming;
}
