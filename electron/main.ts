/**
 * VelumCode2 Electron shell (card #4 skeleton).
 * Full Chromium shell hosting the React 19 UI; Rust core loads via napi-rs
 * (see native/README.md). No v1 paths are touched.
 */
import { app, BrowserWindow, Notification, Tray, ipcMain, webContents, WebContentsView } from "electron";
import { join } from "node:path";

const isPackaged = Boolean(app.isPackaged);
const DIST = join(__dirname, "../dist");
const PRELOAD = join(__dirname, "preload.js");

let win: BrowserWindow | null = null;
let tray: Tray | null = null;
// Card #5: user-visible Chromium tab (webContentsView). Created on demand.
let browserView: WebContentsView | null = null;

function createWindow(): void {
  win = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 760,
    minHeight: 480,
    title: "Velum Code",
    backgroundColor: "#18191b",
    autoHideMenuBar: true,
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  win.loadFile(join(DIST, "index.html"));

  // Close-to-tray (v1 desktop.rs): hide on close, keep agents running.
  win.on("close", (e) => {
    e.preventDefault();
    win?.hide();
  });

  win.webContents.on("did-finish-load", () => {
    // Background-turn completion toasts (v1 windows_notifications.rs parity).
    if (win && !win.isFocused()) {
      new Notification({ title: "Velum Code", body: "A background turn finished." }).show();
    }
  });
}

function createTray(): void {
  // Icon assets are produced by scripts/make-assets.ps1 (v1 pipeline).
  tray = new Tray(join(__dirname, "../src/assets/velum-mark.png"));
  tray.setToolTip("Velum Code");
  tray.on("click", () => {
    win?.show();
    win?.focus();
  });
}

// ------------------------------------------------------------------
// IPC surface: same method names as the Tauri command surface, so the
// renderer service layer compiles unchanged. Each invoke delegates to
// the corresponding napi method once native/ is wired (skeleton: 501).
// ------------------------------------------------------------------
const NATIVE_CHANNELS = [
  "agent:new", "agent:send", "agent:stop", "agent:destroy", "agent-event",
  "pty:spawn", "pty:write", "pty:resize", "pty:kill", "pty-data", "pty-exit",
  "kanban:load", "kanban:save", "memory:read", "memory:write", "bots:list"
];

for (const ch of NATIVE_CHANNELS) {
  ipcMain.handle(ch, async () => {
    throw new Error(`napi method not yet wired in skeleton: ${ch}`);
  });
}

// Card #5 stub: open the user-visible Chromium tab (webContentsView).
ipcMain.handle("browser:open", async (event, url?: string) => {
  const wc = event.sender;
  if (!browserView) {
    browserView = new WebContentsView();
    win?.contentView.addChildView(browserView);
    // Layout: keep within the existing window bounds; card #5 finalizes.
    const { width, height } = browserView.getBounds();
    browserView.setBounds({ x: 0, y: 0, width: width || 800, height: height || 600 });
  }
  await browserView.webContents.loadURL(url || "about:blank");
  // Agent traffic is CDP-driven through the browser tool (tool_control.rs).
  return webContents.getAll().length;
});

void app.whenReady().then(() => {
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  createWindow();
  createTray();

  app.on("second-instance", () => {
    win?.show();
    win?.focus();
  });

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  // Never quit on last close while turns/timers are alive (tray parity).
});
