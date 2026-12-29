// A small macOS host for the same private installation and loopback server as the CLI.
import AppKit
import SwiftUI

private enum Stage { case preparing, needsTools, waiting, starting, running, attached, failed }

private struct Panel: View {
    @ObservedObject var launcher: Launcher

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 12) {
                Image(nsImage: NSApp.applicationIconImage)
                    .resizable().frame(width: 56, height: 56)
                VStack(alignment: .leading, spacing: 3) {
                    Text("Lemoncake").font(.system(size: 25, weight: .bold, design: .serif))
                    Text("Local AI on your Mac  ·  Alpha").foregroundStyle(.secondary)
                }
                Spacer()
                if launcher.busy { ProgressView().controlSize(.small) }
            }
            VStack(alignment: .leading, spacing: 6) {
                Text(launcher.title).font(.headline)
                Text(launcher.detail).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
            }.frame(maxWidth: .infinity, alignment: .leading)
            Divider()
            HStack {
                Button(launcher.stage == .running ? "Stop & Quit" : "Quit") { NSApp.terminate(nil) }
                Spacer()
                switch launcher.stage {
                case .needsTools:
                    Button("Install Apple Tools", action: launcher.installTools).keyboardShortcut(.defaultAction)
                case .waiting, .failed:
                    Button("Try Again", action: launcher.prepare).keyboardShortcut(.defaultAction)
                case .running, .attached:
                    Button("Open Chat", action: launcher.browse).keyboardShortcut(.defaultAction)
                default:
                    EmptyView()
                }
            }.controlSize(.large)
        }.padding(24).frame(width: 438)
    }
}

private final class Launcher: NSObject, ObservableObject, NSApplicationDelegate {
    @Published var stage = Stage.preparing
    @Published var title = "Getting ready…"
    @Published var detail = "Checking your Mac for the tools Lemoncake needs."
    var busy: Bool { stage == .preparing || stage == .starting }
    private var window: NSWindow!
    private var task: Process?
    private var quitting = false
    private let env = ProcessInfo.processInfo.environment
    private lazy var port = UInt16(env["LEMONCAKE_PORT"] ?? "") ?? 8080
    private var url: URL { URL(string: "http://127.0.0.1:\(port)/")! }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let menu = NSMenu()
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "Quit Lemoncake", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let item = NSMenuItem()
        menu.addItem(item)
        item.submenu = appMenu
        NSApp.mainMenu = menu
        window = NSWindow(contentViewController: NSHostingController(rootView: Panel(launcher: self)))
        window.title = "Lemoncake"
        window.styleMask = [.titled, .closable, .miniaturizable]
        window.isReleasedWhenClosed = false
        window.center()
        window.makeKeyAndOrderFront(nil)
        prepare()
    }

    private func show(_ next: Stage, _ heading: String, _ message: String) {
        title = heading
        detail = message
        stage = next
    }

    // Keep the installer, then the supervisor, as the sole owned child. Never stop a
    // server that was already running when this copy of the app opened.
    private func run(_ executable: String, _ arguments: [String], _ done: @escaping (Int32, String) -> Void) {
        let child = Process()
        child.executableURL = URL(fileURLWithPath: executable)
        child.arguments = arguments
        var environment = env
        environment["PATH"] = "/usr/bin:/bin:/usr/sbin:/sbin"
        child.environment = environment
        child.currentDirectoryURL = URL(fileURLWithPath: "/")
        child.standardInput = FileHandle.nullDevice
        let output = Pipe()
        let capturing = stage != .starting
        child.standardOutput = capturing ? output : FileHandle.nullDevice
        child.standardError = FileHandle.nullDevice
        child.terminationHandler = { process in
            let data = capturing ? output.fileHandleForReading.readDataToEndOfFile() : Data()
            DispatchQueue.main.async {
                guard self.task === process else { return }
                self.task = nil
                if self.quitting { NSApp.reply(toApplicationShouldTerminate: true); return }
                done(process.terminationStatus, String(decoding: data, as: UTF8.self)
                     .trimmingCharacters(in: .whitespacesAndNewlines))
            }
        }
        do {
            try child.run()
            task = child
            if !capturing { output.fileHandleForWriting.closeFile() }
        } catch {
            show(.failed, "Could not start Lemoncake", error.localizedDescription)
        }
    }

    func prepare() {
        guard task == nil else { return }
        show(.preparing, "Checking your Mac…", "Looking for Apple’s Command Line Tools.")
        run("/usr/bin/xcode-select", ["-p"]) { code, _ in
            guard code == 0 else {
                self.show(.needsTools, "One more step", "Lemoncake uses Python from Apple’s free Command Line Tools. Choose Install in the next window.")
                return
            }
            guard let script = Bundle.main.path(forResource: "install", ofType: "sh") else {
                self.show(.failed, "Incomplete app", "Copy Lemoncake from the disk image again.")
                return
            }
            self.show(.preparing, "Preparing Lemoncake…", "Free for personal use and noncommercial research. Commercial use requires a paid engine license. First setup downloads the runtime.")
            self.run("/bin/sh", [script, "--app"]) { status, path in
                guard status == 0, path.hasSuffix("/bin/lemoncake") else {
                    self.show(.failed, "Setup could not finish", "Check your internet connection, available disk space and Apple’s Command Line Tools, then try again.")
                    return
                }
                self.start(path)
            }
        }
    }

    func installTools() {
        run("/usr/bin/xcode-select", ["--install"]) { _, _ in
            self.show(.waiting, "Finish installing Apple’s tools", "Wait for the installation to finish, then click Try Again. If no window appeared, check Software Update in System Settings.")
        }
    }

    func browse() {
        if env["LEMONCAKE_NO_BROWSER"] != "1" { NSWorkspace.shared.open(url) }
    }

    private func start(_ path: String) {
        show(.starting, "Starting your local server…", "You can choose a model as soon as the browser opens.")
        probe { ready in
            guard !self.quitting else { return }
            if ready {
                self.show(.attached, "Lemoncake is already running", "Opening the existing local server. Quitting this window leaves that server running.")
                self.browse()
                return
            }
            self.run(path, ["open", "--no-browser", "--port", String(self.port)]) { _, _ in
                if self.stage == .starting {
                    self.show(.failed, "Could not start the local server", "Another app may be using port \(self.port). Close it and try again.")
                } else {
                    self.show(.failed, "The server stopped", "Choose Try Again to start a new session.")
                }
            }
            if let child = self.task { self.waitForServer(child, attempts: 60) }
        }
    }

    private func probe(_ reply: @escaping (Bool) -> Void) {
        // No redirects, credentials or proxy configuration for the local health check.
        let config = URLSessionConfiguration.ephemeral
        config.connectionProxyDictionary = [:]
        config.timeoutIntervalForRequest = 2
        let session = URLSession(configuration: config, delegate: NoRedirect(), delegateQueue: nil)
        session.dataTask(with: url.appendingPathComponent("health")) { data, response, _ in
            let http = response as? HTTPURLResponse
            let name = http?.value(forHTTPHeaderField: "Server")?.trimmingCharacters(in: .whitespaces)
            let info = (try? JSONSerialization.jsonObject(with: data ?? Data())) as? [String: Any]
            let ready = http?.statusCode == 200 && ["ok", "select_model"].contains(info?["status"] as? String ?? "")
            let found = name == "lemoncake" && (ready || http?.statusCode == 401)
            DispatchQueue.main.async { reply(found) }
        }.resume()
        session.finishTasksAndInvalidate()
    }

    private func waitForServer(_ child: Process, attempts: Int) {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
            guard self.task === child, !self.quitting else { return }
            self.probe { ready in
                guard self.task === child, child.isRunning, !self.quitting else { return }
                if ready {
                    self.show(.running, "Running on this Mac", "Choose a model in your browser. Keep Lemoncake open while you chat. Stop & Quit releases the model’s memory.")
                    self.browse()
                } else if attempts > 1 {
                    self.waitForServer(child, attempts: attempts - 1)
                } else {
                    child.terminate()
                }
            }
        }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard let child = task, child.isRunning else { return .terminateNow }
        quitting = true
        if stage == .preparing { child.interrupt() } else { child.terminate() }
        return .terminateLater
    }
}

private final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

let app = NSApplication.shared
private let launcher = Launcher()
app.setActivationPolicy(.regular)
app.delegate = launcher
app.run()
