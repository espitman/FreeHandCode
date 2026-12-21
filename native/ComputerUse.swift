import AppKit
import NaturalLanguage
import ApplicationServices
import ScreenCaptureKit

typealias Object = [String: Any]
func respond(_ value: Object) -> Never {
    FileHandle.standardOutput.write(try! JSONSerialization.data(withJSONObject: value))
    exit(0)
}
func fail(_ message: String) -> Never { respond(["error": message]) }
func attr(_ node: AXUIElement, _ key: String) -> CFTypeRef? {
    var value: CFTypeRef?
    AXUIElementCopyAttributeValue(node, key as CFString, &value)
    return value
}
func string(_ node: AXUIElement, _ key: String) -> String {
    String((attr(node,key) as? String ?? "").prefix(160))
}
func secure(_ node: AXUIElement) -> Bool {
    string(node,"AXSubrole") == "AXSecureTextField" || attr(node,"AXProtectedContent") as? Bool == true
}
func matches(_ app: NSRunningApplication, _ url: URL) -> Bool {
    app.bundleURL?.resolvingSymlinksInPath().path == url.path
}
func requireFront(_ pid: pid_t) {
    if NSWorkspace.shared.frontmostApplication?.processIdentifier != pid {
        fail("Target is not frontmost. Use activate and inspect again.")
    }
}
func windows(_ pid: pid_t) -> [Object] {
    let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly,.excludeDesktopElements], kCGNullWindowID) as? [Object] ?? []
    return list.filter { $0[kCGWindowOwnerPID as String] as? Int32 == pid && $0[kCGWindowLayer as String] as? Int == 0 }
}
func screenshot(_ pid: pid_t, _ id: CGWindowID) {
    guard CGPreflightScreenCaptureAccess() else { fail("Enable Screen Recording for FreeHand Code in macOS Privacy & Security.") }
    if #available(macOS 14, *) {
        SCShareableContent.getExcludingDesktopWindows(true,onScreenWindowsOnly:true) { content, _ in
            guard let window = content?.windows.first(where: { $0.windowID == id && $0.owningApplication?.processID == pid }) else { fail("Window changed") }
            let config = SCStreamConfiguration()
            config.width = Int(window.frame.width)
            config.height = Int(window.frame.height)
            config.showsCursor = false
            config.ignoreShadowsSingleWindow = true
            SCScreenshotManager.captureImage(contentFilter: SCContentFilter(desktopIndependentWindow:window),configuration:config) { image, _ in
                guard let image, let data = NSBitmapImageRep(cgImage:image).representation(using:.jpeg,properties:[.compressionFactor:0.78]) else { fail("Capture failed") }
                respond(["jpeg":data.base64EncodedString(), "window":id, "width":image.width, "height":image.height])
            }
        }
        RunLoop.main.run()
    }
    fail("Window capture requires macOS 14 or newer")
}

let input = (try? JSONSerialization.jsonObject(with:FileHandle.standardInput.readDataToEndOfFile())) as? Object ?? [:]
let action = input["action"] as? String ?? ""
if action == "language" {
    let request = input["request"] as? String ?? ""
    respond(["language": NLLanguageRecognizer.dominantLanguage(for: request)?.rawValue ?? "und"])
}
if action == "status" {
    respond(["accessibility":AXIsProcessTrusted(), "screen":CGPreflightScreenCaptureAccess()])
}
guard let path = input["path"] as? String, path.hasSuffix(".app") else { fail("Select a target app first") }
let url = URL(fileURLWithPath:path).resolvingSymlinksInPath()
guard let bundle = Bundle(url:url), let identifier = bundle.bundleIdentifier else { fail("Invalid app") }
if action == "activate" {
    let config = NSWorkspace.OpenConfiguration()
    config.activates = true
    NSWorkspace.shared.openApplication(at:url,configuration:config) { app, _ in
        guard let app, matches(app,url) else { fail("Could not activate the chosen app") }
        respond(["activated":identifier])
    }
    RunLoop.main.run()
}
guard let app = NSRunningApplication.runningApplications(withBundleIdentifier:identifier).first(where:{matches($0,url)}) else { fail("Use activate first") }
let pid = app.processIdentifier
requireFront(pid)
guard AXIsProcessTrusted() else { fail("Enable Accessibility for FreeHand Code in macOS Privacy & Security.") }
let root = AXUIElementCreateApplication(pid)
AXUIElementSetMessagingTimeout(root, 0.5)
guard let raw = attr(root,"AXFocusedWindow") else { fail("No focused accessible window") }
let window = raw as! AXUIElement
let focused = attr(root,"AXFocusedUIElement")
if let focused, secure(focused as! AXUIElement), action != "inspect" { fail("Protected input is focused") }
var nodes: [AXUIElement] = []
var items: [Object] = []
func collect(_ node:AXUIElement, _ depth:Int) {
    if depth > 22 || nodes.count >= 240 { return }
    let role = string(node,"AXRole")
    if secure(node) { return }
    let index = nodes.count
    nodes.append(node)
    let label = ["AXTitle","AXDescription","AXValue"].map{ string(node,$0) }.filter{ !$0.isEmpty }.joined(separator:" ")
    var actions:CFArray?
    AXUIElementCopyActionNames(node,&actions)
    let press = (actions as? [String] ?? []).contains("AXPress")
    if !label.isEmpty || press || role == "AXTextField" || role == "AXTextArea" {
        var entry:Object = ["index":index,"role":role,"label":String(label.prefix(220)),"press":press]
        if let value = attr(node,"AXValue") as? NSNumber {entry["value"]=value}
        items.append(entry)
    }
    for child in attr(node,"AXChildren") as? [AXUIElement] ?? [] {
        if nodes.count >= 240 { break }
        collect(child,depth+1)
    }
}
if ["inspect","press","set"].contains(action) {
    collect(window,0)
    if let menu = attr(root,"AXMenuBar"), nodes.count < 240 {
        for item in attr(menu as! AXUIElement,"AXChildren") as? [AXUIElement] ?? [] {
            if string(item,"AXTitle") != "Apple" { collect(item,0) }
        }
    }
    if action == "inspect" { respond(["items":items, "truncated":nodes.count >= 240]) }
    guard let index = input["index"] as? Int, nodes.indices.contains(index),
          let item = items.first(where:{$0["index"] as? Int == index}),
          let label = input["label"] as? String, label == item["label"] as? String else { fail("Element changed. Inspect again and use exact label and index.") }
    let target = nodes[index]
    requireFront(pid)
    let result:AXError
    if action == "set" {
        guard ["AXTextField","AXTextArea","AXComboBox"].contains(string(target,"AXRole")), let text = input["text"] as? String else { fail("Select an editable field") }
        result = AXUIElementSetAttributeValue(target,"AXValue" as CFString,text as CFString)
    } else {
        result = AXUIElementPerformAction(target,"AXPress" as CFString)
    }
    guard result == .success else { fail("Action unsupported. Inspect again.") }
    respond(["performed":action])
}
if action == "key" {
    let keys:[String:CGKeyCode] = ["return":36,"tab":48,"escape":53,"space":49,"up":126,"down":125,"left":123,"right":124,"delete":51,"preferences":43]
    guard let name = input["key"] as? String, let code = keys[name] else { fail("Unsupported key") }
    for down in [true,false] {
        let event = CGEvent(keyboardEventSource:nil,virtualKey:code,keyDown:down)
        if name == "preferences" { event?.flags = .maskCommand }
        event?.postToPid(pid)
    }
    respond(["sent":name])
}
guard let info = windows(pid).first, let id = info[kCGWindowNumber as String] as? UInt32,
      let bounds = info[kCGWindowBounds as String] as? [String:Double],
      let x = bounds["X"], let y = bounds["Y"], let w = bounds["Width"], let h = bounds["Height"] else { fail("No visible window") }
if action == "screenshot" { screenshot(pid,id) }
if action == "click" {
    guard let dx = input["x"] as? Double, let dy = input["y"] as? Double,
          dx >= 0, dy >= 0, dx < w, dy < h, input["window"] as? UInt32 == id else { fail("Invalid coordinates or window changed") }
    let point = CGPoint(x:x+dx,y:y+dy)
    var hit:AXUIElement?
    AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(),Float(point.x),Float(point.y),&hit)
    var owner:pid_t = 0
    guard let hit, AXUIElementGetPid(hit,&owner) == .success, owner == pid, !secure(hit) else { fail("Point is covered or protected") }
    requireFront(pid)
    for type in [CGEventType.leftMouseDown,.leftMouseUp] {
        CGEvent(mouseEventSource:nil,mouseType:type,mouseCursorPosition:point,mouseButton:.left)?.postToPid(pid)
    }
    respond(["sent":"click"])
}
fail("Unsupported action")
