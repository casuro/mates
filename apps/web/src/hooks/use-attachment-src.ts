"use client";

import { useMemo, useSyncExternalStore } from "react";
import { useAuiState } from "@assistant-ui/react";
import { useShallow } from "zustand/react/shallow";

/** An address for a file, there for as long as somebody shows it. */
const fileAddress = (file: File | undefined) => {
  let url: string | undefined;
  return {
    get: () => url,
    subscribe: (onChange: () => void) => {
      if (!file) return () => {};
      url = URL.createObjectURL(file);
      onChange();
      return () => {
        if (url) URL.revokeObjectURL(url);
        url = undefined;
      };
    },
  };
};

const useFileSrc = (file: File | undefined) => {
  const address = useMemo(() => fileAddress(file), [file]);
  return useSyncExternalStore(address.subscribe, address.get, () => undefined);
};

export const useAttachmentSrc = () => {
  const { file, src } = useAuiState(
    useShallow((s): { file?: File; src?: string } => {
      if (s.attachment.type !== "image") return {};
      if (s.attachment.file) return { file: s.attachment.file };
      const src = s.attachment.content?.filter((c) => c.type === "image")[0]
        ?.image;
      if (!src) return {};
      return { src };
    }),
  );

  return useFileSrc(file) ?? src;
};
