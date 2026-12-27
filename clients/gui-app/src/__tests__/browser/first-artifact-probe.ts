declare global {
  interface Window {
    __firstArtifact?: {
      hold: () => void;
      requested: () => boolean;
      answer: () => void;
      confirmed: (id: string) => boolean;
    };
  }
}

export {};
