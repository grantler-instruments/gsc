import { expect, it, vi } from "vitest";

vi.mock("./index", () => ({ getPlatform: () => "tauri" }));
const running = { value: false };
vi.mock("./remote-server.tauri", () => ({
  getRemoteServerStatus: vi.fn(async () => ({ running: running.value })),
  startRemoteServer: vi.fn(async () => {
    running.value = true;
    return {};
  }),
  stopRemoteServer: vi.fn(async () => {
    running.value = false;
  }),
}));

import {
  getRemoteServerStatus,
  isRemoteServerRunning,
  startRemoteServer,
  stopRemoteServer,
} from "./remote-server";

it("tracks whether the remote server runs through start, stop and status", async () => {
  expect(isRemoteServerRunning()).toBe(false);
  await startRemoteServer(8766);
  expect(isRemoteServerRunning()).toBe(true);
  await stopRemoteServer();
  expect(isRemoteServerRunning()).toBe(false);
  // Already running before the UI loaded (e.g. after a reload).
  running.value = true;
  await getRemoteServerStatus();
  expect(isRemoteServerRunning()).toBe(true);
});
