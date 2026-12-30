import Foundation
import MachO
import Security

/// Who may tell this program what to do. macOS lets it see the screen, type and listen, so in a release only the app it belongs to is heard:
/// any other program on this Mac could start it and borrow that. build.sh writes that app's identifier into a release (TIMESTAMP=1). A build
/// without it, made on this Mac to be tried here, takes anybody's word and the MATES_MAC_* settings.
public enum Owner {
    public static let app: String? = {
        var size: UInt = 0
        guard let main = _dyld_get_image_header(0),
              let at = main.withMemoryRebound(to: mach_header_64.self, capacity: 1, { getsectiondata($0, "__TEXT", "__mates_app", &size) }) else { return nil }
        // A section that is there and cannot be read is an app nobody is.
        return String(bytes: UnsafeBufferPointer(start: at, count: Int(size)), encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    }()

    /// A setting for trying things out: none in a release.
    public static func setting(_ name: String) -> String? { app == nil ? getenv(name).map { String(cString: $0) } : nil }

    /// Stdin is a socket, as Node makes it, so macOS says who wrote to it last: it has to be the program that started us.
    private static func writer<T: BitwiseCopyable>(_ what: Int32, _ value: T) -> T? {
        var v = value, size = socklen_t(MemoryLayout<T>.size)
        return getsockopt(0, SOL_LOCAL, what, &v, &size) == 0 && size == MemoryLayout<T>.size ? v : nil
    }
    public static func wrote() -> Bool { app == nil || writer(LOCAL_PEERPID, pid_t(0)) == getppid() }

    /// The app started us. What was written before this was known may be from a program that has since become the app: it is thrown away.
    public static func starts() -> Bool {
        guard let app else { return true }
        guard wrote(), let token = writer(LOCAL_PEERTOKEN, audit_token_t()), let team = ownTeam(), signed(token, app: app, team: team) else { return false }
        let flags = fcntl(0, F_GETFL)
        guard flags >= 0, fcntl(0, F_SETFL, flags | O_NONBLOCK) == 0 else { return false }
        var waste = [UInt8](repeating: 0, count: 4096)
        while read(0, &waste, waste.count) > 0 {}
        return fcntl(0, F_SETFL, flags) == 0 && wrote()
    }

    /// Is the running program behind `token` signed by `team` as `app`? Its other programs are not enough: one of them runs any script.
    public static func signed(_ token: audit_token_t, app: String, team: String) -> Bool {
        var code: SecCode?, rule: SecRequirement?
        let who = [kSecGuestAttributeAudit: withUnsafeBytes(of: token) { Data($0) }] as CFDictionary
        guard [app, team].allSatisfy({ $0.range(of: "^[A-Za-z0-9.-]+$", options: .regularExpression) != nil }),
              SecCodeCopyGuestWithAttributes(nil, who, [], &code) == errSecSuccess, let code,
              SecRequirementCreateWithString("anchor apple generic and identifier \"\(app)\" and certificate leaf[subject.OU] = \"\(team)\"" as CFString, [], &rule) == errSecSuccess, let rule
        else { return false }
        return SecCodeCheckValidity(code, [], rule) == errSecSuccess
    }

    private static func ownTeam() -> String? {
        var me: SecCode?, still: SecStaticCode?, info: CFDictionary?
        guard SecCodeCopySelf([], &me) == errSecSuccess, let me, SecCodeCopyStaticCode(me, [], &still) == errSecSuccess, let still,
              SecCodeCopySigningInformation(still, SecCSFlags(rawValue: kSecCSSigningInformation), &info) == errSecSuccess else { return nil }
        return (info as? [CFString: Any])?[kSecCodeInfoTeamIdentifier] as? String
    }
}
