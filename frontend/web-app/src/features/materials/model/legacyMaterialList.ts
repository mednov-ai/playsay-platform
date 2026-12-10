import { createContext, useContext, useEffect } from "react";

export const LegacyMaterialListContext = createContext<(() => Promise<void>) | undefined>(undefined);

/** Load the original full list only when a visible legacy control consumes it. */
export function useLegacyMaterialList(needed: boolean) {
  const load = useContext(LegacyMaterialListContext);
  useEffect(() => {
    if (needed) void load?.();
  }, [load, needed]);
}

