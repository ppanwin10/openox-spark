import OSLog

nonisolated enum Log {
    static let workspace = Logger(subsystem: "com.openox.agent", category: "workspace")
    static let host = Logger(subsystem: "com.openox.agent", category: "host")
}
