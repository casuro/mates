import Foundation
import FreefallCore

/// JSON lines: what Mates says on stdin, what we say on stdout. Anything else printed goes to stderr.
enum Lines {
    nonisolated(unsafe) private static var out: Int32 = 1
    private static let lock = NSLock()

    static func open() {
        out = dup(1)
        _ = fcntl(out, F_SETFD, FD_CLOEXEC)
        dup2(2, 1)
        signal(SIGPIPE, SIG_IGN)
    }

    /// Before the program replaces itself: stdout is stdout again.
    static func handBack() { dup2(out, 1) }

    static func say(_ line: [String: Any]) {
        guard var data = try? JSONSerialization.data(withJSONObject: line, options: [.sortedKeys, .withoutEscapingSlashes]) else { return }
        data.append(10)
        lock.withLock {
            data.withUnsafeBytes { raw in
                var at = 0
                while at < raw.count {
                    let n = write(out, raw.baseAddress! + at, raw.count - at)
                    if n <= 0 { return }
                    at += n
                }
            }
        }
    }

    static func log(_ text: String) { FileHandle.standardError.write(Data((text + "\n").utf8)) }

    /// Each line on the main thread; `end` when Mates is gone.
    static func listen(_ line: @escaping ([String: Any]) -> Void, end: @escaping () -> Void) {
        Thread.detachNewThread {
            while let text = readLine() {
                guard Owner.wrote() else { log("a line from another program"); break }
                guard let object = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any] else {
                    log("not a line for us")
                    continue
                }
                DispatchQueue.main.async { line(object) }
            }
            DispatchQueue.main.async { end() }
        }
    }
}
