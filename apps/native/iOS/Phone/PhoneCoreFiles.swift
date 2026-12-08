// Decision 0082: files for This iPhone's core, as POSIX calls, so errors carry the codes the Host's code checks (ENOENT, EEXIST, ENOTDIR, ENOTEMPTY, EISDIR).
import Foundation

nonisolated enum PhoneCoreFiles {
    private static let codes: [Int32: String] = [ENOENT: "ENOENT", EEXIST: "EEXIST", ENOTDIR: "ENOTDIR", ENOTEMPTY: "ENOTEMPTY", EISDIR: "EISDIR", EACCES: "EACCES", EPERM: "EPERM", EINVAL: "EINVAL", ELOOP: "ELOOP", EXDEV: "EXDEV", EBUSY: "EBUSY"]
    struct Failure: Error { let code: String; let message: String }
    private static func fail(_ number: Int32 = errno) -> Failure { Failure(code: codes[number] ?? "EIO", message: String(cString: strerror(number))) }
    private static func encode(_ object: Any) -> String { (try? String(data: JSONSerialization.data(withJSONObject: object, options: [.fragmentsAllowed]), encoding: .utf8)) ?? "{}" }

    static func handle(_ op: String, _ json: String) -> String {
        let args = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any] ?? [:]
        let path = args["path"] as? String ?? ""
        do { return encode(["value": try run(op, path, args) ?? NSNull()]) }
        catch let failure as Failure { return encode(["error": ["code": failure.code, "message": failure.message]]) }
        catch { return encode(["error": ["code": "EIO", "message": "\(error)"]]) }
    }

    private static func kind(_ mode: mode_t) -> String { switch mode & S_IFMT { case S_IFREG: return "file"; case S_IFDIR: return "directory"; case S_IFLNK: return "symlink"; default: return "other" } }
    private static func millis(_ spec: timespec) -> Double { Double(spec.tv_sec) * 1000 + Double(spec.tv_nsec) / 1e6 }

    private static func run(_ op: String, _ path: String, _ args: [String: Any]) throws -> Any? {
        switch op {
        case "read":
            let fd = open(path, O_RDONLY); guard fd >= 0 else { throw fail() }
            defer { close(fd) }
            var info = stat(); guard fstat(fd, &info) == 0 else { throw fail() }
            if (info.st_mode & S_IFMT) == S_IFDIR { throw fail(EISDIR) }
            var data = Data(); var buffer = [UInt8](repeating: 0, count: 1 << 16)
            while true { let count = read(fd, &buffer, buffer.count); if count < 0 { throw fail() }; if count == 0 { break }; data.append(buffer, count: count) }
            return data.base64EncodedString()
        case "write":
            let data = Data(base64Encoded: args["data"] as? String ?? "") ?? Data()
            var flags = O_WRONLY | O_CREAT
            flags |= (args["append"] as? Bool ?? false) ? O_APPEND : O_TRUNC
            if args["exclusive"] as? Bool ?? false { flags |= O_EXCL }
            let mode = mode_t((args["mode"] as? Int) ?? 0o644)
            let fd = open(path, flags, mode); guard fd >= 0 else { throw fail() }
            defer { close(fd) }
            try data.withUnsafeBytes { raw in var offset = 0; while offset < raw.count { let count = write(fd, raw.baseAddress! + offset, raw.count - offset); if count < 0 { throw fail() }; offset += count } }
            return nil
        case "stat":
            var info = stat()
            guard ((args["follow"] as? Bool ?? true) ? stat(path, &info) : lstat(path, &info)) == 0 else { throw fail() }
            return ["kind": kind(info.st_mode), "size": Int(info.st_size), "mtimeMs": millis(info.st_mtimespec), "ctimeMs": millis(info.st_ctimespec), "birthtimeMs": millis(info.st_birthtimespec),
                            "mode": Int(info.st_mode), "ino": Int(info.st_ino), "dev": Int(info.st_dev), "nlink": Int(info.st_nlink)]
        case "exists": return access(path, F_OK) == 0
        case "readdir":
            guard let directory = opendir(path) else { throw fail() }
            defer { closedir(directory) }
            var entries: [[String: String]] = []
            while let entry = readdir(directory) {
                let name = withUnsafePointer(to: entry.pointee.d_name) { $0.withMemoryRebound(to: CChar.self, capacity: 256) { String(cString: $0) } }
                if name == "." || name == ".." { continue }
                var kindName = "other"
                switch Int32(entry.pointee.d_type) { case DT_DIR: kindName = "directory"; case DT_REG: kindName = "file"; case DT_LNK: kindName = "symlink"
                default: var info = stat(); if lstat(path + "/" + name, &info) == 0 { kindName = kind(info.st_mode) } }
                entries.append(["name": name, "kind": kindName])
            }
            return entries.sorted { $0["name"]! < $1["name"]! }
        case "mkdir":
            if !(args["recursive"] as? Bool ?? false) { guard mkdir(path, 0o755) == 0 else { throw fail() }; return nil }
            var created: String?
            var current = ""
            for component in path.split(separator: "/", omittingEmptySubsequences: true) {
                current += "/" + component
                if mkdir(current, 0o755) == 0 { created = created ?? current } else if errno != EEXIST { throw fail() } else {
                    var info = stat(); if stat(current, &info) == 0 && (info.st_mode & S_IFMT) != S_IFDIR { throw fail(ENOTDIR) }
                }
            }
            return created
        case "rm":
            var info = stat()
            guard lstat(path, &info) == 0 else { if args["force"] as? Bool ?? false { return nil }; throw fail() }
            if (info.st_mode & S_IFMT) == S_IFDIR {
                guard args["recursive"] as? Bool ?? false else { throw fail(EISDIR) }
                do { try FileManager.default.removeItem(atPath: path) } catch { throw fail(EIO) }
            } else if unlink(path) != 0 { throw fail() }
            return nil
        case "unlink": guard unlink(path) == 0 else { throw fail() }; return nil
        case "rmdir": guard rmdir(path) == 0 else { throw fail() }; return nil
        case "rename": guard rename(args["from"] as? String ?? "", args["to"] as? String ?? "") == 0 else { throw fail() }; return nil
        case "realpath": guard let resolved = realpath(path, nil) else { throw fail() }; defer { free(resolved) }; return String(cString: resolved)
        case "readlink":
            var buffer = [CChar](repeating: 0, count: Int(PATH_MAX)); let count = readlink(path, &buffer, buffer.count - 1)
            guard count >= 0 else { throw fail() }; return String(cString: Array(buffer[0..<count]) + [0])
        case "link": guard link(args["from"] as? String ?? "", args["to"] as? String ?? "") == 0 else { throw fail() }; return nil
        case "copy":
            let from = args["from"] as? String ?? "", to = args["to"] as? String ?? ""
            guard access(from, F_OK) == 0 else { throw fail() }
            do { if access(to, F_OK) == 0 { try FileManager.default.removeItem(atPath: to) }; try FileManager.default.copyItem(atPath: from, toPath: to) } catch { throw fail(EIO) }
            return nil
        case "chmod": guard chmod(path, mode_t(args["mode"] as? Int ?? 0o644)) == 0 else { throw fail() }; return nil
        case "mkdtemp":
            var template = Array(((args["prefix"] as? String ?? "/tmp/ox-") + "XXXXXX").utf8CString)
            guard mkdtemp(&template) != nil else { throw fail() }
            return String(cString: template)
        default: throw Failure(code: "ENOSYS", message: "unknown file operation \(op)")
        }
    }
}
