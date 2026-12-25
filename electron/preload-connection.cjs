const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("klasConnection", {
  state: () => ipcRenderer.invoke("klas:connection-state"),
  select: (mode, address) =>
    ipcRenderer.invoke("klas:connection-select", mode, address),
});
