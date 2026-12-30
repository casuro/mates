import Foundation

/// The program starts itself over in the same process, so stdin, stdout and the pid stay.
enum Itself {
    /// Our own name in System Settings: without this macOS counts us as part of the app that started us.
    static func over(_ env: [String: String], handing setup: Setup? = nil) {
        env.forEach { setenv($0.key, $0.value, 1) }
        if let setup, let d = try? JSONSerialization.data(withJSONObject: setup.line) {
            var ends: [Int32] = [0, 0]
            pipe(&ends)
            _ = d.withUnsafeBytes { write(ends[1], $0.baseAddress, $0.count) }
            close(ends[1])
            setenv("MATES_MAC_SETUP", String(ends[0]), 1)  // a pipe's number, never the token
        }
        var attr: posix_spawnattr_t?
        posix_spawnattr_init(&attr)
        posix_spawnattr_setflags(&attr, Int16(POSIX_SPAWN_SETEXEC))
        typealias Disclaim = @convention(c) (UnsafeMutablePointer<posix_spawnattr_t?>, Int32) -> Int32
        if let f = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "responsibility_spawnattrs_setdisclaim") {
            _ = unsafeBitCast(f, to: Disclaim.self)(&attr, 1)
        }
        var argv = CommandLine.arguments.map { strdup($0) } + [nil]
        posix_spawn(nil, Bundle.main.executablePath!, nil, &attr, &argv, environ)
        Lines.log("could not start over: \(errno)")
    }

    static func handedSetup() -> Setup? {
        guard let n = getenv("MATES_MAC_SETUP").flatMap({ Int32(String(cString: $0)) }) else { return nil }
        unsetenv("MATES_MAC_SETUP")
        let d = FileHandle(fileDescriptor: n, closeOnDealloc: true).readDataToEndOfFile()
        return (try? JSONSerialization.jsonObject(with: d) as? [String: Any]).flatMap(Setup.init)
    }
}
