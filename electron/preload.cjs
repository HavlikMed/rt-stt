const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("rtDesktop", {
  getToken: () => ipcRenderer.invoke("stt:get-token"),
  correct: (text, instructions) => ipcRenderer.invoke("stt:correct", text, instructions),
  onRecordCommand: (handler) => {
    const listener = (_event, payload) => handler(payload);
    ipcRenderer.on("device:record-command", listener);
    return () => ipcRenderer.removeListener("device:record-command", listener);
  },
});
