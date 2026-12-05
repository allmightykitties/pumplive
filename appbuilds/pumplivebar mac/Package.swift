// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "PumpLiveBar",
    platforms: [
        .macOS(.v13)
    ],
    products: [
        .executable(name: "PumpLiveBar", targets: ["PumpLiveBar"])
    ],
    targets: [
        .executableTarget(
            name: "PumpLiveBar",
            path: "Sources/PumpLiveBar"
        ),
        .testTarget(
            name: "PumpLiveBarTests",
            dependencies: ["PumpLiveBar"],
            path: "Tests/PumpLiveBarTests"
        )
    ]
)
