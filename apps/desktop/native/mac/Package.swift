// swift-tools-version: 6.2
import PackageDescription

let v5: [SwiftSetting] = [.swiftLanguageMode(.v5)]
let package = Package(
    name: "MatesMac",
    platforms: [.macOS(.v14)],
    // FluidAudio 0.18.8, by its commit. No traits: only what hears is built, not what speaks or tells voices apart.
    dependencies: [.package(url: "https://github.com/FluidInference/FluidAudio.git", revision: "7e73ea3099706a21cf06e478c4440d1e9cdd0830", traits: [])],
    targets: [
        .target(name: "FreefallCore", swiftSettings: v5),
        .target(name: "FreefallClient", dependencies: ["FreefallCore"], swiftSettings: v5),
        .target(name: "EndOfTurn", swiftSettings: v5),
        .executableTarget(name: "Checks", dependencies: ["FreefallCore", "FreefallClient", "EndOfTurn"], swiftSettings: v5),  // swift run Checks
        .executableTarget(name: "MatesMac", dependencies: ["FreefallCore", "FreefallClient", "EndOfTurn", .product(name: "FluidAudio", package: "FluidAudio")], swiftSettings: v5),
    ]
)
