import Foundation
import FreefallCore

/// Where the AI is, as Mates gives it.
struct Setup: Equatable {
    var baseUrl: String, token: String, planner: String, quick: String

    init?(_ line: [String: Any]) {
        guard let b = line["baseUrl"] as? String, let t = line["token"] as? String, !t.contains("\n"),
              let p = line["planner"] as? String, let q = line["quick"] as? String else { return nil }
        (baseUrl, token, planner, quick) = (b, t, p, q)
    }

    var line: [String: Any] { ["do": "setup", "baseUrl": baseUrl, "token": token, "planner": planner, "quick": quick] }
    func sameBrain(_ o: Setup) -> Bool { baseUrl == o.baseUrl && planner == o.planner && quick == o.quick }
}

/// The Python part. It answers only this program (owner token) and ends when its stdin closes.
final class Brain {
    private(set) var setup: Setup
    let owner = BrainLaunch.newOwnerToken()
    let port: Int
    private let process = Process()
    private let input = Pipe()
    private(set) var up = false
    private var waiting: [(Bool) -> Void] = []
    var gone: () -> Void = {}

    init?(_ setup: Setup, data: URL) {
        guard let port = Self.freePort() else { return nil }
        self.setup = setup
        self.port = port
        let home = Owner.setting("MATES_MAC_BRAIN").map { URL(fileURLWithPath: $0) }
            ?? Bundle.main.resourceURL!.appendingPathComponent("brain")
        process.executableURL = home.appendingPathComponent("bin/python3")
        process.arguments = ["-I", "-B", "-m", "freefall.cli", "serve", "--port", String(port),
                             "--provider", "openai-compatible:" + setup.planner,
                             "--decider", "structured:openai-compatible:" + setup.quick, "--stt", "off"]
        process.currentDirectoryURL = data
        process.environment = [
            "HOME": data.path, "PATH": "/usr/bin:/bin", "LANG": "en_US.UTF-8", "TMPDIR": NSTemporaryDirectory(),
            "MATES_EMBEDDED": "1", "FREEFALL_EXIT_WITH_APP": "1",
            "FREEFALL_OPENAI_COMPATIBLE_BASE_URL": setup.baseUrl,
        ]
        let out = Pipe()
        process.standardInput = input
        process.standardOutput = out
        process.standardError = FileHandle.standardError
        out.fileHandleForReading.readabilityHandler = { [weak self] h in
            let d = h.availableData
            if d.isEmpty { h.readabilityHandler = nil; return }
            let text = String(decoding: d, as: UTF8.self)
            Lines.log(text.trimmingCharacters(in: .newlines))
            if text.contains("brain listening") { DispatchQueue.main.async { self?.settle(true) } }
        }
        process.terminationHandler = { [weak self] _ in
            DispatchQueue.main.async {
                self?.settle(false)
                self?.gone()
            }
        }
        do { try process.run() } catch {
            Lines.log("brain: \(error)")
            return nil
        }
        // Not in its environment, which any program of this person can read (brain/freefall/embedded.py).
        say(owner)
        say(setup.token)
    }

    private func say(_ line: String) { try? input.fileHandleForWriting.write(contentsOf: Data((line + "\n").utf8)) }

    private func settle(_ ok: Bool) {
        up = ok
        let w = waiting
        waiting = []
        w.forEach { $0(ok) }
    }

    func whenUp(_ then: @escaping (Bool) -> Void) {
        if up { then(true) } else if process.isRunning { waiting.append(then) } else { then(false) }
    }

    func renew(_ s: Setup) {
        setup = s
        say(s.token)
    }

    func stop() {
        gone = {}
        process.terminationHandler = nil
        try? input.fileHandleForWriting.close()
    }

    private static func freePort() -> Int? {
        let fd = socket(AF_INET, SOCK_STREAM, 0)
        defer { close(fd) }
        var a = sockaddr_in()
        a.sin_family = sa_family_t(AF_INET)
        a.sin_addr.s_addr = inet_addr("127.0.0.1")
        var size = socklen_t(MemoryLayout<sockaddr_in>.size)
        let ok = withUnsafeMutablePointer(to: &a) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, size) == 0 && getsockname(fd, $0, &size) == 0 }
        }
        return ok ? Int(UInt16(bigEndian: a.sin_port)) : nil
    }
}
