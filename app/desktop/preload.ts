import { contextBridge, type IpcRendererEvent, ipcRenderer } from "electron";
import type { Host } from "../host/contract.ts";

const host: Host = {
  request: (name, params) => ipcRenderer.invoke("request", name, params),
  on(event, listener) {
    const forward = (
      _: IpcRendererEvent,
      sent: string,
      payload: Parameters<typeof listener>[0],
    ) => {
      if (sent === event) listener(payload);
    };
    ipcRenderer.on("event", forward);
    return () => {
      ipcRenderer.off("event", forward);
    };
  },
};

contextBridge.exposeInMainWorld("host", host);
