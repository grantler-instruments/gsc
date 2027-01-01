import type { RemoteServerInfo, RemoteServerStatus } from "../types/remote";
import { getPlatform } from "./index";

/**
 * Last known server state, kept by the wrappers below (every start, stop and
 * status query goes through them). Lets store-change broadcasts skip
 * serializing the whole project when nobody can receive it.
 */
let serverRunning = false;

export function isRemoteServerRunning(): boolean {
  return serverRunning;
}

export async function getLocalIp(): Promise<string> {
  if (getPlatform() !== "tauri") {
    const { getLocalIp: get } = await import("./remote-server.web");
    return get();
  }
  const { getLocalIp: get } = await import("./remote-server.tauri");
  return get();
}

export async function getRemoteServerStatus(): Promise<RemoteServerStatus> {
  const { getRemoteServerStatus: get } =
    getPlatform() !== "tauri"
      ? await import("./remote-server.web")
      : await import("./remote-server.tauri");
  const status = await get();
  serverRunning = status.running;
  return status;
}

export async function startRemoteServer(port: number, pin?: string): Promise<RemoteServerInfo> {
  const { startRemoteServer: start } =
    getPlatform() !== "tauri"
      ? await import("./remote-server.web")
      : await import("./remote-server.tauri");
  const info = await start(port, pin);
  serverRunning = true;
  return info;
}

export async function stopRemoteServer(): Promise<void> {
  const { stopRemoteServer: stop } =
    getPlatform() !== "tauri"
      ? await import("./remote-server.web")
      : await import("./remote-server.tauri");
  await stop();
  serverRunning = false;
}

export async function remoteBroadcast(message: string): Promise<void> {
  if (getPlatform() !== "tauri") {
    const { remoteBroadcast: broadcast } = await import("./remote-server.web");
    return broadcast(message);
  }
  const { remoteBroadcast: broadcast } = await import("./remote-server.tauri");
  return broadcast(message);
}

export async function setRemoteProjectRoot(rootDir: string | null): Promise<void> {
  if (getPlatform() !== "tauri") return;
  const { setRemoteProjectRoot: set } = await import("./remote-server.tauri");
  return set(rootDir);
}
