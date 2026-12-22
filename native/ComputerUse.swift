import AppKit
import Security
import ApplicationServices
import ScreenCaptureKit

typealias Object = [String: Any]
// AppKit uses bottom-left coordinates. AX and Quartz use the top-left of display 1.
func elementBounds(_ element: AXUIElement) -> CGRect? {
    guard let p = attr(element,"AXPosition"), let s = attr(element,"AXSize"),
          CFGetTypeID(p) == AXValueGetTypeID(), CFGetTypeID(s) == AXValueGetTypeID() else { return nil }
    var point = CGPoint.zero
    var size = CGSize.zero
    guard AXValueGetValue(p as! AXValue,.cgPoint,&point), AXValueGetValue(s as! AXValue,.cgSize,&size),
          size.width > 0, size.height > 0 else { return nil }
    return CGRect(origin:point,size:size)
}

final class CursorArt: NSView {
    override var isFlipped: Bool { true }
    let blue = NSColor(srgbRed:0.21, green:0.53, blue:1, alpha:1)
    let logo = NSImage(contentsOf:URL(fileURLWithPath:CommandLine.arguments[0])
        .deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("assets/icon.png"))
    var pulse: CGFloat = 0
    var caption = ""
    var left = false
    var above = false
    override func draw(_ dirtyRect:NSRect) {
        let tip = CGPoint(x:bounds.midX,y:bounds.midY)
        let r = 6 + 19*pulse
        let circle = NSBezierPath(ovalIn:CGRect(x:tip.x-r,y:tip.y-r,width:r*2,height:r*2))
        blue.withAlphaComponent(0.26*(1-pulse)).setFill()
        circle.fill()
        blue.withAlphaComponent(0.85*(1-pulse)).setStroke()
        circle.lineWidth = 2
        circle.stroke()
        NSGraphicsContext.saveGraphicsState()
        let shadow = NSShadow()
        shadow.shadowBlurRadius = 4
        shadow.shadowOffset = NSSize(width:0,height:-1)
        shadow.shadowColor = .black.withAlphaComponent(0.38)
        shadow.set()
        let dx:CGFloat = left ? -1 : 1, dy:CGFloat = above ? -1 : 1
        let arrow = NSBezierPath()
        arrow.move(to:tip)
        for (x,y) in [(7,24),(12,16),(22,14)] {
            arrow.line(to:CGPoint(x:tip.x+dx*CGFloat(x),y:tip.y+dy*CGFloat(y)))
        }
        arrow.close()
        arrow.lineJoinStyle = .round
        arrow.lineWidth = 3.2
        NSColor.white.setStroke()
        arrow.stroke()
        blue.setFill()
        arrow.fill()
        let font = NSFont.systemFont(ofSize:12,weight:.semibold)
        let label = NSAttributedString(string:"FreeHand · " + caption,
            attributes:[.font:font,.foregroundColor:NSColor.white])
        let w = ceil(label.size().width)+37
        let box = NSRect(x:left ? tip.x-w-14 : tip.x+14,y:above ? tip.y-48 : tip.y+21,width:w,height:27)
        let pill = NSBezierPath(roundedRect:box,xRadius:13.5,yRadius:13.5)
        NSColor(srgbRed:0.08,green:0.31,blue:0.78,alpha:0.98).setFill()
        pill.fill()
        NSGraphicsContext.restoreGraphicsState()
        NSColor.white.withAlphaComponent(0.42).setStroke()
        pill.stroke()
        logo?.draw(in:NSRect(x:box.minX+4,y:box.minY+4,width:19,height:19),
                   from:.zero,operation:.sourceOver,fraction:1,respectFlipped:true,hints:nil)
        label.draw(at:NSPoint(x:box.minX+26,y:box.midY-label.size().height/2))
    }
}

final class AgentCursor {
    private let art = CursorArt(frame:NSRect(x:0,y:0,width:400,height:120))
    private var pointer:NSPanel?
    private var outline:NSPanel?
    private var point:CGPoint?
    private let reduce = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    private func panel(_ frame:CGRect) -> NSPanel {
        let p = NSPanel(contentRect:frame,styleMask:[.borderless,.nonactivatingPanel],
                        backing:.buffered,defer:false)
        p.isOpaque = false
        p.backgroundColor = .clear
        p.hasShadow = false
        p.ignoresMouseEvents = true
        p.hidesOnDeactivate = false
        p.level = .popUpMenu
        p.collectionBehavior = [.canJoinAllSpaces,.fullScreenAuxiliary,.ignoresCycle,.transient]
        return p
    }
    private func animate(_ duration:Double, _ frame:(CGFloat)->Void) {
        let start = ProcessInfo.processInfo.systemUptime
        while true {
            let t = min(1,(ProcessInfo.processInfo.systemUptime-start)/duration)
            frame(t)
            if t >= 1 { break }
            RunLoop.main.run(until:Date().addingTimeInterval(0.015))
        }
    }
    func show(_ rect:CGRect, _ caption:String, highlight:Bool = false, exact:CGPoint? = nil) {
        guard Thread.isMainThread, !rect.isEmpty else { return }
        _ = NSApplication.shared.setActivationPolicy(.prohibited)
        guard let top = NSScreen.screens.first?.frame.maxY else { return }
        let target = exact ?? CGPoint(x:rect.midX,y:highlight ? rect.midY : rect.minY+min(25,rect.height/2))
        let end = CGPoint(x:target.x,y:top-target.y)
        guard let screen = NSScreen.screens.first(where:{$0.frame.contains(end)}) else { return }
        var start = CGPoint(x:end.x-65,y:end.y+35)
        if let prev = input["cursorFrom"] as? [Double], prev.count == 2 {
            start = CGPoint(x:prev[0],y:top-prev[1])
        }
        if reduce { start = end }
        point = target
        art.left = end.x+188 > screen.frame.maxX
        art.above = end.y-55 < screen.frame.minY
        art.caption = caption
        let p = panel(art.bounds)
        pointer = p
        p.contentView = art
        p.alphaValue = 0
        p.orderFrontRegardless()
        animate(reduce ? 0.06 : 0.29) { t in
            let k = 1-pow(1-t,3)
            p.setFrameOrigin(CGPoint(x:start.x+(end.x-start.x)*k-self.art.bounds.midX,
                                     y:start.y+(end.y-start.y)*k-self.art.bounds.midY))
            p.alphaValue = min(1,t*5)
        }
        if highlight {
            let frame = CGRect(x:rect.minX,y:top-rect.maxY,width:rect.width,height:rect.height)
                .insetBy(dx:-3,dy:-3).intersection(screen.frame)
            let h = panel(frame)
            h.contentView?.wantsLayer = true
            h.contentView?.layer?.cornerRadius = min(10,frame.height/2)
            h.contentView?.layer?.borderWidth = 2
            h.contentView?.layer?.borderColor = art.blue.cgColor
            h.contentView?.layer?.backgroundColor = art.blue.withAlphaComponent(0.08).cgColor
            h.order(.below,relativeTo:p.windowNumber)
            outline = h
        }
        p.display()
    }
    func finish(clicked:Bool) -> [CGFloat]? {
        guard let point, let pointer else { return nil }
        animate(clicked ? 0.52 : 0.39) { t in
            if clicked && !self.reduce {
                self.art.pulse = t
                self.art.needsDisplay = true
            }
            pointer.alphaValue = min(1, (1-t)*4)
            self.outline?.alphaValue = pointer.alphaValue
        }
        pointer.orderOut(nil)
        outline?.orderOut(nil)
        return [point.x,point.y]
    }
}

var cursor: AgentCursor?
func respond(_ value: Object) -> Never {
    var value = value
    if let point = cursor?.finish(clicked:value["error"] == nil && ["click","press"].contains(action)) {
        value["cursorAt"] = point
    }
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
func requireFront(_ pid: pid_t) {
    if NSWorkspace.shared.frontmostApplication?.processIdentifier != pid {
        fail("Target lost focus. Stop and let the user resume when ready.")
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
                DispatchQueue.main.async {
                    if NSWorkspace.shared.frontmostApplication?.processIdentifier == pid {
                        showWindow(pid,"Capture")
                    }
                    respond(["jpeg":data.base64EncodedString(), "window":id, "width":image.width, "height":image.height])
                }
            }
        }
        RunLoop.main.run()
    }
    fail("Window capture requires macOS 14 or newer")
}

let input = (try? JSONSerialization.jsonObject(with:FileHandle.standardInput.readDataToEndOfFile())) as? Object ?? [:]
let action = input["action"] as? String ?? ""
if action == "status" {
    respond(["accessibility":AXIsProcessTrusted(), "screen":CGPreflightScreenCaptureAccess()])
}
guard let path = input["path"] as? String, path.hasSuffix(".app") else { fail("Select a target app first") }
let url = URL(fileURLWithPath:path).resolvingSymlinksInPath()
guard let bundle = Bundle(url:url), let identifier = bundle.bundleIdentifier else { fail("Invalid app") }
// A signed launcher can hand off to an updated bundle in Application Support.
func matches(_ app: NSRunningApplication, _ url: URL) -> Bool {
    guard !app.isTerminated, app.bundleIdentifier == identifier else { return false }
    if app.bundleURL?.resolvingSymlinksInPath().path == url.path { return true }
    var installed: SecStaticCode?
    var requirement: SecRequirement?
    var running: SecCode?
    let flags = SecCSFlags(rawValue: 0)
    let attributes = [kSecGuestAttributePid as String: app.processIdentifier] as CFDictionary
    guard SecStaticCodeCreateWithPath(url as CFURL, flags, &installed) == errSecSuccess,
          let installed,
          SecCodeCopyDesignatedRequirement(installed, flags, &requirement) == errSecSuccess,
          let requirement,
          SecCodeCopyGuestWithAttributes(nil, attributes, flags, &running) == errSecSuccess,
          let running else { return false }
    return SecCodeCheckValidity(running, flags, requirement) == errSecSuccess
}
func targetApp() -> NSRunningApplication? {
    let candidates = NSRunningApplication.runningApplications(withBundleIdentifier:identifier)
        .filter { $0.activationPolicy != .prohibited && matches($0,url) }
    if let front = candidates.first(where: { $0.isActive }) { return front }
    if let exact = candidates.first(where: { $0.bundleURL?.resolvingSymlinksInPath().path == url.path }) { return exact }
    return candidates.count == 1 ? candidates.first : nil
}

func showWindow(_ pid:pid_t, _ caption:String) {
    guard let cursor, let entry = windows(pid).first,
          let bounds = entry[kCGWindowBounds as String] as? NSDictionary,
          let frame = CGRect(dictionaryRepresentation:bounds) else { return }
    cursor.show(frame,caption)
}
if action == "activate" {
    var launchError: String?
    let existing = targetApp()
    let reopen = existing.map { candidate in
        guard AXIsProcessTrusted(), candidate.activationPolicy == .regular else { return false }
        let element = AXUIElementCreateApplication(candidate.processIdentifier)
        return (attr(element,"AXWindows") as? [AXUIElement])?.isEmpty == true
    } ?? false
    if existing == nil || reopen {
        let config = NSWorkspace.OpenConfiguration()
        config.activates = false
        NSWorkspace.shared.openApplication(at:url,configuration:config) { _, error in
            launchError = error?.localizedDescription
        }
    }
    if reopen { RunLoop.main.run(until: Date().addingTimeInterval(0.45)) }
    let deadline = Date().addingTimeInterval(10)
    while Date() < deadline {
        if let candidate = targetApp(), candidate.isFinishedLaunching {
            respond(["activated":identifier, "pid":candidate.processIdentifier, "background":!candidate.isActive])
        }
        RunLoop.main.run(until:Date().addingTimeInterval(0.15))
    }
    fail(launchError ?? "Could not connect to " + identifier)
}
guard let app = targetApp() else { fail("Use activate first") }
let pid = app.processIdentifier
guard AXIsProcessTrusted() else { fail("Enable Accessibility for FreeHand Code in macOS Privacy & Security.") }
let root = AXUIElementCreateApplication(pid)
AXUIElementSetMessagingTimeout(root, 0.5)
// A helper invocation must never take focus from the user.
let background = !app.isActive || app.isHidden
if !background && input["cursor"] as? Bool == true { cursor = AgentCursor() }
func needsForeground() -> Never {
    respond(["foregroundRequired":true, "error":"Unavailable in background. Use a direct accessibility action or ask the user to bring the target window forward. Do not retry activation."])
}
if background && ["key","click"].contains(action) { needsForeground() }
func availableWindows() -> [AXUIElement] {
    attr(root,"AXWindows") as? [AXUIElement] ?? []
}
func raiseWindow(_ w: AXUIElement) {
    if attr(w,"AXMinimized") as? Bool == true {
        AXUIElementSetAttributeValue(w,"AXMinimized" as CFString,kCFBooleanFalse)
    }
    AXUIElementSetAttributeValue(w,"AXMain" as CFString,kCFBooleanTrue)
    AXUIElementPerformAction(w,"AXRaise" as CFString)
    Thread.sleep(forTimeInterval:0.22)
}
func focusedWindow() -> AXUIElement? {
    guard let value = attr(root,"AXFocusedWindow"), CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
    return (value as! AXUIElement)
}
if action == "windows" {
    let list: [Object] = availableWindows().enumerated().map { index, w in
        ["index":index, "label":string(w,"AXTitle"), "minimized":attr(w,"AXMinimized") as? Bool ?? false,
         "main":attr(w,"AXMain") as? Bool ?? false]
    }
    if app.isActive { showWindow(pid,"Windows") }
    respond(["windows":list,"pid":pid])
}
// Match AX to Quartz by geometry. Never capture an unrelated top window.
func windowNumber(_ w: AXUIElement) -> UInt32? {
    guard let frame = elementBounds(w) else { return nil }
    let matches = windows(pid).filter { entry in
        guard let bounds = entry[kCGWindowBounds as String] as? NSDictionary,
              let rect = CGRect(dictionaryRepresentation:bounds) else { return false }
        return rect.integral == frame.integral
    }
    guard matches.count == 1 else { return nil }
    return matches[0][kCGWindowNumber as String] as? UInt32
}
if action == "focus_window" {
    let list = availableWindows()
    guard let index = input["index"] as? Int, list.indices.contains(index),
          let title = input["label"] as? String, string(list[index],"AXTitle") == title else {
        fail("Window list changed. Use windows again.")
    }
    if background {
        guard let id = windowNumber(list[index]) else { needsForeground() }
        respond(["focused":title, "pid":pid, "background":true, "selection":["pid":pid,"window":id]])
    }
    requireFront(pid)
    raiseWindow(list[index])
    guard let current = focusedWindow(), CFEqual(current,list[index]) else {fail("Window could not be focused")}
    showWindow(pid,"Focus")
    requireFront(pid)
    respond(["focused":title, "pid":pid])
}
let electron = app.bundleURL.flatMap { Bundle(url:$0) }?.privateFrameworksURL.map({
    FileManager.default.fileExists(atPath:$0.appendingPathComponent("Electron Framework.framework").path)
}) == true
if action == "inspect" && electron {
    AXUIElementSetAttributeValue(root,"AXManualAccessibility" as CFString,kCFBooleanTrue)
    Thread.sleep(forTimeInterval:0.2)
}
let selection = input["selection"] as? Object
func resolveWindow() -> AXUIElement? {
    if let selection {
        guard selection["pid"] as? Int32 == pid, let id = selection["window"] as? UInt32 else { return nil }
        let matches = availableWindows().filter { windowNumber($0) == id }
        return matches.count == 1 ? matches.first : nil
    }
    if let current = focusedWindow() { return current }
    let list = availableWindows()
    return background && list.count == 1 ? list.first : nil
}
let waitUntil = Date().addingTimeInterval(1.2)
while resolveWindow() == nil && Date() < waitUntil { Thread.sleep(forTimeInterval:0.08) }
guard let window = resolveWindow() else { fail("Window changed or unavailable. Use windows and focus_window.") }
let windowID = windowNumber(window)
func requireWindow() {
    if !background && action != "inspect" && action != "screenshot" { requireFront(pid) }
    guard let current = resolveWindow(), CFEqual(current,window) else { fail("Window changed. Inspect again.") }
    if !background && selection != nil {
        guard let front = focusedWindow(), CFEqual(front,window) else { needsForeground() }
    }
}
if let expected = input["snapshot"] as? Object {
    guard expected["pid"] as? Int32 == pid, expected["window"] as? UInt32 == windowID,
          expected["title"] as? String == string(window,"AXTitle") else {
        fail("Window changed. Inspect the intended window again.")
    }
}
func indicate(_ element:AXUIElement?, _ caption:String) {
    guard app.isActive, let cursor, let frame = elementBounds(window) else { return }
    if let element, !CFEqual(window,element), let rect = elementBounds(element),
       !rect.intersection(frame).isEmpty {
        cursor.show(rect.intersection(frame),caption,highlight:true)
    } else {
        cursor.show(frame,caption)
    }
    requireWindow()
}
let focused = attr(root,"AXFocusedUIElement")
let snapshot: Object = ["pid":pid,"window":windowID as Any,"title":string(window,"AXTitle")]
if let focused, secure(focused as! AXUIElement), action != "inspect" { fail("Protected input is focused") }
let nodeLimit = 1200
let offset = max(0,input["offset"] as? Int ?? 0)
let query = input["query"] as? String ?? ""
var nodes: [AXUIElement] = []
var items: [Object] = []
var truncated = false
func collect(_ node:AXUIElement, _ depth:Int, limit:Int = nodeLimit) {
    if depth > 32 || nodes.count >= limit { truncated = true; return }
    let role = string(node,"AXRole")
    if secure(node) { return }
    let index = nodes.count
    nodes.append(node)
    let label = ["AXTitle","AXDescription","AXValue"].map{ string(node,$0) }.filter{ !$0.isEmpty }.joined(separator:" ")
    var actions:CFArray?
    AXUIElementCopyActionNames(node,&actions)
    let press = (actions as? [String] ?? []).contains("AXPress")
    if !label.isEmpty || press || role == "AXTextField" || role == "AXTextArea" || role == "AXComboBox" || role == "AXSearchField" {
        var entry:Object = ["index":index,"role":role,"label":String(label.prefix(220)),"press":press]
        if let value = attr(node,"AXValue") as? NSNumber {entry["value"]=value}
        if let enabled = attr(node,"AXEnabled") as? Bool, !enabled {entry["disabled"]=true}
        if attr(node,"AXFocused") as? Bool == true {entry["focused"]=true}
        items.append(entry)
    }
    // Reserve room for later siblings (e.g. the composer below a long transcript).
    let children = attr(node,"AXChildren") as? [AXUIElement] ?? []
    let reserve = min(90, (limit - nodes.count) / 4)
    for (i,child) in children.enumerated() {
        if nodes.count >= limit { truncated = true; break }
        let remaining = children.count - i - 1
        let reserved = min(reserve, remaining * 15)
        if nodes.count < limit - reserved {
            collect(child, depth+1, limit:limit-reserved)
        } else {
            truncated = true
        }
    }
}
let inputActions = ["set","type","paste"]
let editors = ["AXTextField","AXTextArea","AXComboBox","AXSearchField"]
func sameFocus(_ target: AXUIElement) -> Bool {
    guard let w = focusedWindow(), CFEqual(w,window), NSWorkspace.shared.frontmostApplication?.processIdentifier == pid,
          let current = attr(root,"AXFocusedUIElement"),
          CFEqual(current,target), !secure(target) else { return false }
    return true
}
func shortcut(_ code: CGKeyCode) {
    for down in [true,false] {
        let event = CGEvent(keyboardEventSource:nil,virtualKey:code,keyDown:down)
        event?.flags = .maskCommand
        event?.postToPid(pid)
    }
}
func paste(_ text: String, into target: AXUIElement) -> Bool {
    let pb = NSPasteboard.general
    let original = pb.changeCount
    var saved: [NSPasteboardItem] = []
    for item in pb.pasteboardItems ?? [] {
        let copy = NSPasteboardItem()
        for type in item.types {
            guard let data = item.data(forType:type), copy.setData(data,forType:type) else { return false }
        }
        saved.append(copy)
    }
    guard original == pb.changeCount, sameFocus(target) else { return false }
    pb.clearContents()
    let ready = pb.setString(text,forType:.string)
    let owned = pb.changeCount
    defer {
        if pb.changeCount == owned {
            pb.clearContents()
            if !saved.isEmpty { pb.writeObjects(saved) }
        }
    }
    guard ready, sameFocus(target), pb.changeCount == owned else { return false }
    shortcut(9)
    Thread.sleep(forTimeInterval:0.45)
    return true
}
func typeText(_ text:String, into target:AXUIElement) -> Bool {
    // Never simulate Return or Tab as part of a message.
    guard !text.unicodeScalars.contains(where:CharacterSet.controlCharacters.contains) else { return false }
    for character in text {
        let units = Array(String(character).utf16)
        guard units.count <= 20, sameFocus(target) else { return false }
        for down in [true,false] {
            guard let event = CGEvent(keyboardEventSource:nil,virtualKey:0,keyDown:down) else { return false }
            event.flags = []
            event.keyboardSetUnicodeString(stringLength:units.count,unicodeString:units)
            event.postToPid(pid)
        }
        Thread.sleep(forTimeInterval:0.006)
    }
    return true
}
func exact(_ target:AXUIElement, _ expected:String) -> Bool {
    guard !secure(target), let value = attr(target,"AXValue") as? String else { return false }
    return value.replacingOccurrences(of:"\r\n",with:"\n") == expected.replacingOccurrences(of:"\r\n",with:"\n")
}
func fill(_ target:AXUIElement, _ text:String, _ index:Int) -> Never {
    guard editors.contains(string(target,"AXRole")), !secure(target) else { fail("Select an editable field") }
    if background {
        if !exact(target,text) {
            AXUIElementSetAttributeValue(target,"AXValue" as CFString,text as CFString)
            Thread.sleep(forTimeInterval:0.25)
        }
        requireWindow()
        guard exact(target,text) else { needsForeground() }
        respond(["snapshot":snapshot,"performed":"set","verified":true,"index":index,"pid":pid,"characters":text.count,"background":true])
    }
    var method = action
    if method == "set" && !electron {
        AXUIElementSetAttributeValue(target,"AXValue" as CFString,text as CFString)
        Thread.sleep(forTimeInterval:0.2)
    }
    if !exact(target,text) {
        requireWindow()
        if electron && string(target,"AXRole") == "AXTextArea" {
            AXUIElementPerformAction(target,"AXPress" as CFString)
        }
        AXUIElementSetAttributeValue(target,"AXFocused" as CFString,kCFBooleanTrue)
        Thread.sleep(forTimeInterval:0.15)
        guard sameFocus(target) else { fail("Field not focused. Inspect again.") }
        if text.isEmpty { fail("Empty replacement unsupported here") }
        if method == "set" || text.count > 500 || text.contains(where: { $0.isNewline || $0 == "\t" }) { method = "paste" }
        shortcut(0)
        Thread.sleep(forTimeInterval:0.1)
        guard sameFocus(target) else { fail("Focus changed before input") }
        let ok = method == "paste" ? paste(text,into:target) : typeText(text,into:target)
        guard ok else { fail("Could not enter text safely. Do not submit.") }
    }
    Thread.sleep(forTimeInterval:0.3)
    requireFront(pid)
    guard exact(target,text) else { fail("Full field text does not match. Do not submit. Inspect and retry.") }
    respond(["background":false,"snapshot":snapshot,"performed":method,"verified":true,"index":index,"pid":pid,"characters":text.count])
}
func verifyPending() {
    guard let check = input["pending"] as? Object else { return }
    guard let expected = check["text"] as? String, !expected.isEmpty,
          check["pid"] as? Int32 == pid,
          check["window"] == nil || check["window"] as? UInt32 == windowID else { fail("Submission blocked: invalid target") }
    let candidates = nodes.filter { editors.contains(string($0,"AXRole")) && exact($0,expected) }
    guard candidates.count == 1 else { fail("Submission blocked: field changed or text mismatch. Inspect and re-enter text.") }
    if action == "key" && ["return","enter"].contains(input["key"] as? String ?? "") && !sameFocus(candidates[0]) {
        fail("Submission blocked: editor lost focus")
    }
    requireWindow()
}

if ["inspect","press"].contains(action) || inputActions.contains(action) || input["pending"] != nil {

    collect(window,0)
    if electron && action == "inspect" {
        // Chromium publishes the accessibility tree asynchronously.
        let deadline = Date().addingTimeInterval(2)
        while nodes.count < 12 && Date() < deadline {
            Thread.sleep(forTimeInterval:0.2)
            requireWindow()
            truncated = false
            nodes.removeAll()
            items.removeAll()
            collect(window,0)
        }
    }
    if let menu = attr(root,"AXMenuBar"), nodes.count < nodeLimit {
        for item in attr(menu as! AXUIElement,"AXChildren") as? [AXUIElement] ?? [] {
            if string(item,"AXTitle") != "Apple" { collect(item,0) }
        }
    }
    if action == "inspect" {
        requireWindow()
        let filtered = items.filter { item in query.isEmpty || ["role","label"].contains(where:{ key in
            (item[key] as? String ?? "").localizedCaseInsensitiveContains(query)
        }) }
        let page = Array(filtered.dropFirst(offset).prefix(160))
        var response:Object = ["background":background || !app.isActive, "items":page, "snapshot":snapshot, "truncated":truncated || nodes.count >= nodeLimit]
        if filtered.count > offset + page.count {response["nextOffset"]=offset+page.count}
        let match = query.isEmpty ? nil : page.first?["index"] as? Int
        indicate(match.map { nodes[$0] }, "Inspect")
        respond(response)
    }
    if !inputActions.contains(action) { verifyPending() }
    if action == "press" || inputActions.contains(action) {
        guard let label = input["label"] as? String else {fail("Inspect and provide a label or index")}
        let candidates = items.filter { item in
            guard let name = item["label"] as? String, let role = item["role"] as? String else { return false }
            if inputActions.contains(action) && !editors.contains(role) { return false }
            if let expectedRole = input["expectedRole"] as? String, role != expectedRole { return false }
            return name.trimmingCharacters(in:.whitespacesAndNewlines) == label.trimmingCharacters(in:.whitespacesAndNewlines)
        }
        let requested = input["index"] as? Int
        let hit = candidates.first { $0["index"] as? Int == requested }
        guard let item = hit ?? (candidates.count == 1 && !label.isEmpty ? candidates.first : nil),
              let index = item["index"] as? Int else {fail("Element missing or ambiguous. Inspect again.")}
        guard item["disabled"] as? Bool != true else { fail("Control is disabled") }
        let target = nodes[index]
        requireWindow()
        indicate(target, action == "press" ? "Click" : action.capitalized)
        if cursor != nil {
            if !inputActions.contains(action) { verifyPending() }
            guard !secure(target), string(target,"AXRole") == item["role"] as? String else {
                fail("Control changed. Inspect again.")
            }
        }
        if inputActions.contains(action) {
            guard let text = input["text"] as? String else { fail("Missing text") }
            fill(target,text,index)
        }
        guard AXUIElementPerformAction(target,"AXPress" as CFString) == .success else { fail("Action unsupported. Inspect again.") }
        respond(["performed":action,"background":background])
    }
}
if action == "key" {
    let keys:[String:CGKeyCode] = ["enter":36,"esc":53,"backspace":51,"pageup":116,"pagedown":121,"home":115,"end":119,"shift-tab":48,"find":3,"select-all":0,"return":36,"tab":48,"escape":53,"space":49,"up":126,"down":125,"left":123,"right":124,"delete":51,"preferences":43]
    guard let name = input["key"] as? String, let code = keys[name] else { fail("Unsupported key") }
    requireWindow()
    indicate(focused.map { $0 as! AXUIElement }, "Key")
    if cursor != nil {
        let current = attr(root,"AXFocusedUIElement")
        if let focused {
            guard sameFocus(focused as! AXUIElement) else { fail("Keyboard focus changed") }
        } else if current != nil { fail("Keyboard focus changed") }
        verifyPending()
    }
    for down in [true,false] {
        let event = CGEvent(keyboardEventSource:nil,virtualKey:code,keyDown:down)
        if name == "shift-tab" {event?.flags = .maskShift}
        if name == "find" || name == "select-all" {event?.flags = .maskCommand}
        if name == "preferences" { event?.flags = .maskCommand }
        event?.postToPid(pid)
    }
    respond(["sent":name])
}
requireWindow()
guard let id = windowID, let info = windows(pid).first(where: { $0[kCGWindowNumber as String] as? UInt32 == id }),
      let bounds = info[kCGWindowBounds as String] as? [String:Double],
      let x = bounds["X"], let y = bounds["Y"], let w = bounds["Width"], let h = bounds["Height"] else { fail("No visible window") }
if action == "screenshot" { screenshot(pid,id) }
if action == "click" {
    guard let dx = input["x"] as? Double, let dy = input["y"] as? Double,
          dx >= 0, dy >= 0, dx < w, dy < h, input["window"] as? UInt32 == id else { fail("Invalid coordinates or window changed") }
    let point = CGPoint(x:x+dx,y:y+dy)
    cursor?.show(CGRect(origin:point,size:CGSize(width:1,height:1)),"Click",exact:point)
    guard windows(pid).first?[kCGWindowBounds as String] as? [String:Double] == bounds else {fail("Window moved")}
    var hit:AXUIElement?
    AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(),Float(point.x),Float(point.y),&hit)
    var owner:pid_t = 0
    guard let hit, AXUIElementGetPid(hit,&owner) == .success, owner == pid, !secure(hit) else { fail("Point is covered or protected") }
    requireWindow()
    for type in [CGEventType.leftMouseDown,.leftMouseUp] {
        CGEvent(mouseEventSource:nil,mouseType:type,mouseCursorPosition:point,mouseButton:.left)?.postToPid(pid)
    }
    respond(["sent":"click"])
}
fail("Unsupported action")
