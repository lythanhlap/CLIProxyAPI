// Electron shell for the CLIProxyAPI usage dashboard. It runs the same GUI server as the web
// version (gui/server.mjs) in-process and shows it in a native window with a tray icon.
import { app, BrowserWindow, Tray, Menu, shell, nativeImage, dialog } from "electron";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

// The proxy release ships cli-proxy-api.exe on Windows and cli-proxy-api on macOS / Linux.
const PROXY_EXE = process.platform === "win32" ? "cli-proxy-api.exe" : "cli-proxy-api";
const hasProxyExe = (dir) => Boolean(dir) && fs.existsSync(path.join(dir, PROXY_EXE));

// Resolves the folder that holds the proxy binary and config.yaml: env var, the folder next to
// the app, a previously chosen folder, or ask the user once and remember the answer.
function resolveRoot() {
  if (process.env.CLIPROXY_ROOT) return process.env.CLIPROXY_ROOT;
  const candidate = app.isPackaged
    ? process.env.PORTABLE_EXECUTABLE_DIR || path.dirname(process.execPath)
    : path.resolve(here, "..", "..");
  if (hasProxyExe(candidate)) return candidate;

  const settingsFile = path.join(app.getPath("userData"), "settings.json");
  let settings = {};
  try {
    settings = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
  } catch {
    // no saved settings yet
  }
  if (hasProxyExe(settings.root)) return settings.root;

  for (;;) {
    const picked = dialog.showOpenDialogSync({
      title: `Chọn thư mục chứa ${PROXY_EXE}`,
      properties: ["openDirectory"],
    });
    if (!picked || !picked.length) return null;
    if (hasProxyExe(picked[0])) {
      fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
      fs.writeFileSync(settingsFile, JSON.stringify({ ...settings, root: picked[0] }, null, 2));
      return picked[0];
    }
    dialog.showErrorBox("CLIProxy Usage", `Thư mục này không có ${PROXY_EXE}. Hãy chọn lại.`);
  }
}

let win = null;
let tray = null;
let baseUrl = "";
let gui = null;
let quitting = false;

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => showWindow());
  // macOS: clicking the Dock icon reopens the hidden window.
  app.on("activate", () => showWindow());
  app.whenReady().then(boot);
}

async function boot() {
  const root = resolveRoot();
  if (!root) {
    app.quit();
    return;
  }
  process.env.CLIPROXY_ROOT = root;
  gui = await import(pathToFileURL(path.join(here, "app", "server.mjs")).href);
  try {
    baseUrl = await gui.startGuiServer();
  } catch (err) {
    if (err.code !== "EADDRINUSE") {
      dialog.showErrorBox("CLIProxy Usage", `Không khởi động được dashboard: ${err.message}`);
      app.quit();
      return;
    }
    // Another dashboard (e.g. the web version) already serves this port: reuse it, so only
    // one collector drains the usage queue.
    gui = null;
    baseUrl = `http://127.0.0.1:${process.env.CLIPROXY_GUI_PORT || 8318}`;
  }
  createWindow();
  createTray();
}

function withToken(url) {
  const token = process.env.CLIPROXY_GUI_TOKEN;
  return token ? `${url}${url.includes("?") ? "&" : "?"}token=${encodeURIComponent(token)}` : url;
}

function createWindow() {
  win = new BrowserWindow({
    width: 1360,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: "#0f1117",
    title: "CLIProxy Usage",
    icon: path.join(here, "app", "icon.png"),
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  win.loadURL(withToken(`${baseUrl}/usage`));
  // Open external links (OAuth login pages, etc.) in the system browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (!url.startsWith(baseUrl)) shell.openExternal(url);
    return { action: url.startsWith(baseUrl) ? "allow" : "deny" };
  });
  win.on("close", (e) => {
    if (!quitting) {
      e.preventDefault();
      win.hide();
    }
  });
}

function showWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function createTray() {
  const icon = nativeImage.createFromPath(path.join(here, "app", "icon.png")).resize({ width: 16, height: 16 });
  tray = new Tray(icon);
  tray.setToolTip("CLIProxy Usage");
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "Mở dashboard usage", click: () => { showWindow(); win.loadURL(withToken(`${baseUrl}/usage`)); } },
      { label: "Mở bảng điều khiển", click: () => { showWindow(); win.loadURL(withToken(`${baseUrl}/`)); } },
      { label: "Mở trong trình duyệt", click: () => shell.openExternal(withToken(`${baseUrl}/usage`)) },
      { type: "separator" },
      { label: "Thoát (dừng proxy)", click: () => { quitting = true; app.quit(); } },
    ])
  );
  tray.on("click", showWindow);
}

app.on("before-quit", () => {
  quitting = true;
  if (gui) gui.stopGuiServer();
});
app.on("window-all-closed", (e) => e.preventDefault());
