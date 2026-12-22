const {dialog, ipcMain, shell, systemPreferences} = require("electron");
const path = require("path");
const {execFile} = require("child_process");
const {promisify} = require("util");

module.exports = function registerComputer(read, write, catalog, getWindow) {
  function store(config) {
    const cursor = config.cursor ?? read("computer",{}).cursor ?? true;
    write("computer", (config.path || config.auto) ? {...config, cursor, vision:catalog.available().filter(m=>m.vision).map(m=>m.id)} : {cursor});
  }
  function state() {
    const cfg = read("computer", {});
    return {cursor:cfg.cursor !== false, auto:!!cfg.auto, name:cfg.path ? path.basename(cfg.path, ".app") : "", screen:!!cfg.screen,
      accessibility:systemPreferences.isTrustedAccessibilityClient(false),
      recording:systemPreferences.getMediaAccessStatus("screen") === "granted"};
  }
  ipcMain.handle("computer", async (_event, action) => {
    if (action === "auto") store({auto:true, screen:!!read("computer",{}).screen});
    else if (action === "choose") {
      const result = await dialog.showOpenDialog(getWindow(), {
        title:"Allow Computer Use for one application", defaultPath:"/Applications",
        properties:["openFile"],filters:[{name:"macOS application",extensions:["app"]}],
      });
      const target = result.filePaths[0];
      if (!result.canceled && target?.endsWith(".app")) {
        const {stdout} = await promisify(execFile)("/usr/bin/plutil",
          ["-extract","CFBundlePackageType","raw","-o","-",path.join(target,"Contents/Info.plist")]);
        if (stdout.trim() !== "APPL") throw Error("Choose an application");
        store({path:target, screen:false});
      }
    } else if (action === "off") store({});
    else if (action === "cursor") {
      const cfg = read("computer",{});
      store({...cfg, cursor:cfg.cursor === false});
    }
    else if (action === "screen") {
      const cfg = read("computer",{});
      if (cfg.path || cfg.auto) store({...cfg, screen:!cfg.screen});
    } else if (action === "accessibility" || action === "recording") {
      const pane = action === "accessibility" ? "Accessibility" : "ScreenCapture";
      await shell.openExternal("x-apple.systempreferences:com.apple.preference.security?Privacy_" + pane);
    }
    return state();
  });
  return () => {
    const cfg = read("computer",{});
    if (cfg.path || cfg.auto) store(cfg);
  };
};
