import { app, BrowserWindow, ipcMain, globalShortcut, session } from "electron";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

if (process.platform === "linux") {
  app.commandLine.appendSwitch("no-sandbox");
  app.commandLine.appendSwitch("disable-setuid-sandbox");
}

const BACKEND_URL = (process.env.RT_BACKEND_URL || "https://api.todofor.ai/stt").replace(/\/$/, "");
const BACKEND_TOKEN = process.env.RT_BACKEND_TOKEN || "TMP_SIXZERO_API_KEY";

function backendHeaders(contentType = "application/json") {
  const headers = new Headers();
  if (contentType) headers.set("content-type", contentType);
  if (BACKEND_TOKEN) headers.set("x-rtstt-token", BACKEND_TOKEN);
  return headers;
}

function broadcast(channel, payload) {
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send(channel, payload);
}

function createWindow() {
  const mainWindow = new BrowserWindow({
    width: 1240,
    height: 900,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: join(__dirname, "preload.cjs"),
    },
  });
  mainWindow.loadFile(join(__dirname, "..", "web", "index.html"));
}

ipcMain.handle("stt:get-token", async () => {
  console.log(`[desktop] token request -> ${BACKEND_URL}/token`);
  const res = await fetch(`${BACKEND_URL}/token`, {
    method: "POST",
    headers: backendHeaders("")
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error || data?.detail || `Token request failed (${res.status})`);
  return data;
});

ipcMain.handle("stt:correct", async (_e, text, instructions) => {
  console.log(`[desktop] correct request -> ${BACKEND_URL}/correct`);
  const res = await fetch(`${BACKEND_URL}/correct`, {
    method: "POST",
    headers: backendHeaders("application/json"),
    body: JSON.stringify({ text, instructions }),
  });
  const body = await res.text();
  if (!res.ok) throw new Error(body || `Correct failed (${res.status})`);
  return body;
});

app.whenReady().then(() => {
  console.log(`[desktop] backend_url=${BACKEND_URL}`);

  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
    if (permission === "media" || permission === "hid") return callback(true);
    callback(false);
  });
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => {
    if (permission === "media" || permission === "hid") return true;
    return false;
  });
  session.defaultSession.setDevicePermissionHandler(({ deviceType }) => {
    return deviceType === "hid";
  });
  session.defaultSession.on("select-hid-device", (event, details, callback) => {
    event.preventDefault();
    const dev = details.deviceList.find(d => d.vendorId === 0x0911);
    callback(dev?.deviceId ?? "");
  });

  createWindow();
  globalShortcut.register("CommandOrControl+Shift+R", () => {
    broadcast("device:record-command", { command: "toggle", at: Date.now() });
  });
  globalShortcut.register("CommandOrControl+Super+F12", () => {
    broadcast("device:record-command", { command: "toggle", at: Date.now() });
  });
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("will-quit", () => {
  globalShortcut.unregisterAll();
});
