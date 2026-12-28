import { contextBridge, type IpcRendererEvent, ipcRenderer } from "electron";
import type { Host } from "../host/contract.ts";

const host: Host = {
  async request(name, params) {
    // Told here and not by the page, whose own scripts can't reach this.
    if (name === "web.open" && !navigator.userActivation.isActive) {
      const message =
        "The app opens your browser only on a click or a key. Click the link again.";
      return { ok: false, error: { category: "validation", message } };
    }
    return ipcRenderer.invoke("request", name, params);
  },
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
