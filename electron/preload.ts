/**
 * Preload bridge (contextBridge) between the React renderer and the
 * Electron main process. Mirrors the Tauri IPC method names 1:1 so
 * existing service layers keep compiling (see main.ts NATIVE_CHANNELS).
 */
import { contextBridge, ipcRenderer } from "electron";

const NATIVE_CHANNELS = [
  "agent:new", "agent:send", "agent:stop", "agent:destroy",
  "pty:spawn", "pty:write", "pty:resize", "pty:kill",
  "kanban:load", "kanban:save", "memory:read", "memory:write", "bots:list",
  "browser:open"
] as const;

type Channel = (typeof NATIVE_CHANNELS)[number];

const api = {
  invoke: (channel: Channel, ...args: unknown[]): Promise<unknown> =>
    ipcRenderer.invoke(channel, ...args),
  on: (channel: "agent-event" | "pty-data" | "pty-exit", cb: (payload: unknown) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: unknown) => cb(payload);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  }
};

contextBridge.exposeInMainWorld("velum", api);
