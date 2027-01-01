import { useEffect } from "react";
import { startMemoryManager } from "../audio/memory-manager";
import { getPlatform } from "../platform";
import { isRemoteClient } from "../platform/remote-mode";
import { useProjectStore } from "../stores/project";
import { useTransportStore } from "../stores/transport";
import { useVfsStore } from "../stores/vfs";

export function useMediaMemoryManager(ready: boolean): void {
  useEffect(() => {
    if (!ready || isRemoteClient()) return;
    return startMemoryManager({
      // Web has no reliable RAM reading: preload only, never evict.
      pollPressure: getPlatform() === "tauri",
      getProtection: () => ({
        cueLists: useProjectStore.getState().cueLists,
        activeCueIds: useTransportStore.getState().activeCueIds,
        runningSequences: useTransportStore.getState().runningSequences,
      }),
      subscribe: (listener) => {
        const project = useProjectStore.subscribe(listener);
        const transport = useTransportStore.subscribe(listener);
        // Assets register after the project loads; preload once they exist.
        const vfs = useVfsStore.subscribe(listener);
        return () => {
          project();
          transport();
          vfs();
        };
      },
    });
  }, [ready]);
}
