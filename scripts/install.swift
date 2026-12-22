import Foundation
import Darwin

let fm = FileManager.default
let source = URL(fileURLWithPath: "dist/FreeHand Code-darwin-arm64/FreeHand Code.app")
let target = URL(fileURLWithPath: "/Applications/FreeHand Code.app")
let stage = target.deletingLastPathComponent().appendingPathComponent(".freehand-\(UUID().uuidString)")
let candidate = stage.appendingPathComponent(target.lastPathComponent)

func run(_ executable: String, _ arguments: [String]) throws {
    let task = Process()
    task.executableURL = URL(fileURLWithPath: executable)
    task.arguments = arguments
    try task.run()
    task.waitUntilExit()
    if task.terminationStatus != 0 { throw NSError(domain: executable, code: Int(task.terminationStatus)) }
}

func validate(_ url: URL, _ version: String? = nil) throws {
    let info = url.appendingPathComponent("Contents/Info.plist")
    guard (try url.resourceValues(forKeys: [.isSymbolicLinkKey])).isSymbolicLink != true,
          let plist = NSDictionary(contentsOf: info),
          plist["CFBundleIdentifier"] as? String == "local.freehandcode.desktop",
          version == nil || plist["CFBundleShortVersionString"] as? String == version
    else { throw NSError(domain: "Unexpected application identity or version at \(url.path)", code: 1) }
    try run("/usr/bin/codesign", ["--verify", "--deep", "--strict", url.path])
}

do {
    guard let version = ProcessInfo.processInfo.environment["npm_package_version"] else {
        throw NSError(domain: "Run via npm run build", code: 1)
    }
    try fm.createDirectory(at: stage, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
    defer { try? fm.removeItem(at: stage) }
    try run("/usr/bin/ditto", [source.path, candidate.path])
    try validate(candidate, version)
    if fm.fileExists(atPath: target.path) {
        try validate(target)
        // Preserve the pinned bundle directory and atomically replace its signed contents.
        let incoming = candidate.appendingPathComponent("Contents")
        let current = target.appendingPathComponent("Contents")
        for dir in [incoming, current] {
            let info = try dir.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey])
            guard info.isDirectory == true, info.isSymbolicLink != true else {
                throw NSError(domain: "Invalid Contents directory", code: 1)
            }
        }
        func exchange() throws {
            guard renamex_np(incoming.path, current.path, UInt32(RENAME_SWAP)) == 0 else {
                throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
            }
        }
        try exchange()
        do {
            try validate(target, version)
        } catch {
            try exchange()
            throw error
        }
    } else {
        try fm.moveItem(at: candidate, to: target)
    }
    print("Installed \(target.path) v\(version)")
} catch {
    fputs("Installation failed: \(error)\n", stderr)
    exit(1)
}
