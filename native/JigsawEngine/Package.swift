// swift-tools-version:5.9
import PackageDescription

// JigsawEngine contains all gameplay logic that does not depend on UIKit or SwiftUI:
// puzzle generation, piece geometry, grouping, snapping, coordinate maths and the
// persistence format. It builds and tests on macOS, iOS and Linux (`swift test`).
let package = Package(
    name: "JigsawEngine",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [
        .library(name: "JigsawEngine", targets: ["JigsawEngine"]),
    ],
    targets: [
        .target(name: "JigsawEngine"),
        .testTarget(name: "JigsawEngineTests", dependencies: ["JigsawEngine"]),
    ]
)
