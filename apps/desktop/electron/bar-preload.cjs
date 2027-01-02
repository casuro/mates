// The door between the bar of Wingmate and the main process (mac-bar.cjs): `window.bar`, as src/types.ts has it.

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("bar", {
  ...Object.fromEntries(["state", "stop", "allow", "move", "answer", "size"].map((n) => [n, (...args) => ipcRenderer.invoke(`bar.${n}`, ...args)])),
  onLevel: (cb) => {
    const heard = (_e, level) => cb(level);
    ipcRenderer.on("on:level", heard);
    return () => ipcRenderer.off("on:level", heard);
  },
  onState: (cb) => ipcRenderer.on("on:bar", (_e, state) => cb(state)),
});
