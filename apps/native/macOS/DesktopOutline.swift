import AppKit
import ApplicationServices
import Carbon.HIToolbox
import CoreGraphics

/// Decision 0049, agent computer use: a bounded accessibility outline of the app in front, with element IDs a model can act on.
/// Secure fields are marked and never carry a value. Frames are 0–1 of the main display.
nonisolated struct DesktopOutline {
    struct Element {
        let id: String
        let element: AXUIElement
        let role: String
        let label: String
        let value: String?
        let terminalText: String?
        /// Decision 0303: what stands at the foot of a terminal as it is there, where `value` leaves out its rules and wide gaps.
        var foot: String?
        let secure: Bool
        let enabled: Bool
        let frame: CGRect
    }

    var app: NSRunningApplication?
    var checkedWindow: AXUIElement?
    var verticalScrollBars: [AXUIElement] = []
    var windowTitle: String?
    var elements: [Element] = []
    var truncated = false
    /// Part of the window wasn't read, since the app answers too slowly or the window holds too much.
    var unread = false
    var protectedContent = false
    /// Hardly anything is in it. Many apps put together what a window says only once they are asked for it, or some time after the Mac was unlocked.
    var bare: Bool { elements.count < 3 && words.count < 200 && app?.bundleIdentifier != TerminalTabs.bundleID }
    /// All that a window says, also what is left out of a long one.
    var words = ""
    /// The names of its tabs and options, also of tabs that aren't shown. They tell that something is there, not what is in it.
    var tabs: [String] = []
    var rows: [String] { elements.filter { $0.role == kAXRowRole && !$0.label.isEmpty }.map(\.label) }

    private static let roles: Set<String> = ["AXButton", "AXCheckBox", "AXRadioButton", "AXPopUpButton", "AXMenuButton", "AXTextField", "AXTextArea",
                                             "AXComboBox", "AXSlider", "AXLink", "AXStaticText", "AXMenuItem", "AXCell", "AXImage", "AXIncrementor", "AXDisclosureTriangle"]

    /// Decision 0300: a window read for what it says has the rows of its lists as well, where many apps keep the state of what is in them.
    static func takes(_ role: String, checked: Bool, whole: Bool) -> Bool { roles.contains(role) || (checked || whole) && role == kAXRowRole }

    /// Whether an element's words are part of what the window says.
    static func says(_ role: String) -> Bool { role != kAXRadioButtonRole }

    /// Walks the focused window of `app`: at most `limit` elements and a bounded number of visits, so a huge window can't stall the bridge.
    /// IDs carry `prefix`, unique per observation, so the Host can tell an ID from an older observation.
    /// `behind`: this window of the app, read where it is (decision 0296), so nothing about it depends on what is in front. An app that answers slowly is read for a few seconds at most.
    /// `whole`: read for what it says (decision 0300). Of a long one its start and its end are kept, and what holds `named`: what a chat or a log says last comes last. Where time runs out, the end is read before what stands between.
    static func read(_ app: NSRunningApplication?, limit: Int, prefix: String = "e", checked: Bool = false,
                     visibleTerminal: Bool = false, reviewWindow: Bool = false, terminalProgress: Bool = false, watchWindow: Bool = false,
                     behind: AXUIElement? = nil, whole: Bool = false, named: String? = nil, beside: AXUIElement? = nil) -> DesktopOutline {
        var outline = DesktopOutline(app: app)
        guard let app else { return outline }
        let root = AXUIElementCreateApplication(app.processIdentifier)
        AXUIElementSetMessagingTimeout(root, 1)
        let focused = element(root, kAXFocusedWindowAttribute)
        let terminal = visibleTerminal && app.bundleIdentifier == "com.apple.Terminal"
        guard let window = behind ?? focused ?? (attribute(root, kAXWindowsAttribute) as? [AXUIElement])?.first else { return outline }
        if checked || terminal && terminalProgress || watchWindow { outline.checkedWindow = focused }
        outline.windowTitle = string(window, kAXTitleAttribute)
        let display = CGDisplayBounds(CGMainDisplayID())
        var visits = 0
        if let behind {
            // Terminal's text is everything it still keeps, so the part that shows is asked for on its own.
            let names = asked + (terminal ? [] : [kAXValueAttribute]), begin = ContinuousClock.now
            var count = 0, silent = 0
            /// `without`: a part of it that was read before.
            func sweep(_ part: AXUIElement, without: AXUIElement? = nil) -> (items: [Element], cut: Bool) {
                LookPlace.sweep(part, first: { silent < 2 && visits < (beside == nil ? 4_000 : 12_000) && ContinuousClock.now < begin + .seconds(5) && (whole || count < limit) },
                                last: { silent < 2 && whole && visits < 8_000 && ContinuousClock.now < begin + .seconds(10) }) { node -> (item: Element?, children: [AXUIElement]) in
                    guard node != without else { return (nil, []) }
                    visits += 1
                    AXUIElementSetMessagingTimeout(node, 3)
                    guard let known = answers(node, names) else { silent += 1; return (nil, []) }
                    guard known[kAXRoleAttribute] as? String != kAXApplicationRole else { return (nil, []) }
                    let children = known[kAXChildrenAttribute] as? [AXUIElement] ?? []
                    // Decision 0303: read for its message boxes, nothing else counts.
                    if beside != nil, !SendCheck.roles.contains(known[kAXRoleAttribute] as? String ?? "") || !SendCheck.editable(node) || SendCheck.searches(name(node)) { return (nil, children) }
                    let item = describe(node, display: display, id: "\(prefix)\(count + 1)", checked: checked, terminal: terminal, terminalProgress: terminalProgress, behind: true, whole: whole) {
                        names.contains($0) ? known[$0] : attribute(node, $0)
                    }
                    if item != nil { count += 1 }
                    return (item, children)
                }
            }
            let found = beside.map { SendCheck.nearest(to: $0, top: behind, parent: { element($0, kAXParentAttribute) }) { sweep($0, without: $1) } } ?? sweep(behind)
            outline.elements = found.items
            outline.unread = found.cut || silent > 0
            outline.truncated = outline.unread
            if whole {
                outline.words = found.items.filter { !$0.secure && says($0.role) }.map { "\($0.label) \($0.value ?? "")" }.joined(separator: "\n")
                outline.tabs = found.items.filter { !says($0.role) && !$0.label.isEmpty }.map(\.label)
                let kept = LookPlace.keep(found.items, limit: limit) { element in named.map { says(element.role) && LookPlace.holds("\(element.label) \(element.value ?? "")", $0) } ?? false }
                outline.elements = kept.items
                if kept.cut { outline.truncated = true }
            }
            return outline
        }
        // Some apps report an element among its own descendants (even the application itself), so each element is visited once.
        var seen = Set<AXUIElement>()
        func walk(_ node: AXUIElement, depth: Int) {
            guard depth < 40, visits < 4000 else { if reviewWindow { outline.truncated = true }; return }
            guard !outline.truncated, seen.insert(node).inserted else { return }
            let role = string(node, kAXRoleAttribute)
            if watchWindow, role == kAXScrollAreaRole,
               let bar = element(node, kAXVerticalScrollBarAttribute), string(bar, kAXRoleAttribute) == kAXScrollBarRole,
               element(bar, kAXWindowAttribute) == focused, attribute(bar, kAXEnabledAttribute) as? Bool == true,
               let bounds = frame(of: bar), bounds.width > 0, bounds.height > 0, display.intersects(bounds) {
                outline.verticalScrollBars.append(bar)
            }
            if reviewWindow && (role == nil || role == kAXSheetRole || role == "AXSecureTextField" || string(node, kAXSubroleAttribute) == kAXSecureTextFieldSubrole) {
                outline.protectedContent = true
            }
            guard role != kAXApplicationRole else { return }
            visits += 1
            if let entry = describe(node, display: display, id: "\(prefix)\(outline.elements.count + 1)", checked: checked,
                                    terminal: terminal, terminalProgress: terminalProgress, behind: false, whole: whole, get: { attribute(node, $0) }) {
                guard outline.elements.count < limit else { outline.truncated = true; return }
                outline.elements.append(entry)
            }
            for child in attribute(node, kAXChildrenAttribute) as? [AXUIElement] ?? [] { walk(child, depth: depth + 1) }
        }
        walk(window, depth: 0)
        if visits >= 4000 { outline.truncated = true }
        return outline
    }

    /// Decision 0296: the windows of `app` on this Space, the one in use there first, with their titles.
    static func windows(of app: NSRunningApplication) -> [(window: AXUIElement, title: String)] {
        let root = AXUIElementCreateApplication(app.processIdentifier)
        AXUIElementSetMessagingTimeout(root, 1)
        let first = [element(root, kAXFocusedWindowAttribute), element(root, kAXMainWindowAttribute)].compactMap { $0 }
        var seen = Set<AXUIElement>()
        return (first + (attribute(root, kAXWindowsAttribute) as? [AXUIElement] ?? [])).filter { string($0, kAXRoleAttribute) == kAXWindowRole && seen.insert($0).inserted }
            .map { ($0, string($0, kAXTitleAttribute) ?? "") }
    }

    /// Whether the app is too busy to say which windows it has, so that none is said to be missing then.
    static func silent(_ pid: pid_t) -> Bool {
        let root = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(root, 3)
        return answers(root, [kAXWindowsAttribute]) == nil
    }

    /// The window a title means: the same words first, then one that contains them; without a title, the one in use.
    static func pick(_ title: String?, from titles: [String]) -> Int? {
        guard let title = title?.trimmingCharacters(in: .whitespacesAndNewlines), !title.isEmpty else { return titles.isEmpty ? nil : 0 }
        return titles.firstIndex { $0.localizedCaseInsensitiveCompare(title) == .orderedSame } ?? titles.firstIndex { $0.localizedCaseInsensitiveContains(title) }
    }

    private static func describe(_ node: AXUIElement, display: CGRect, id: String, checked: Bool, terminal: Bool, terminalProgress: Bool, behind: Bool, whole: Bool, get: (String) -> AnyObject?) -> Element? {
        guard let role = get(kAXRoleAttribute) as? String, takes(role, checked: checked, whole: whole),
              let frame = frame(position: get(kAXPositionAttribute), size: get(kAXSizeAttribute)), frame.width > 1, frame.height > 1 else { return nil }
        let secure = get(kAXSubroleAttribute) as? String == kAXSecureTextFieldSubrole
        let sample = terminal && role == kAXTextAreaRole && !secure ? terminalSample(node, limit: behind ? 4_000 : 500, compact: terminalProgress || behind, behind: behind) : nil
        let text = secure || sample != nil ? sample?.text : (get(kAXValueAttribute) as? String).map { String($0.prefix(500)) }
        var named: String?
        for name in [kAXTitleAttribute, kAXDescriptionAttribute, kAXPlaceholderValueAttribute, kAXHelpAttribute] where named == nil {
            if let words = get(name) as? String, !words.isEmpty { named = words }
        }
        let label = String((named ?? (role == "AXStaticText" ? text : nil) ?? "").prefix(200))
        let editable = role == "AXTextField" || role == "AXTextArea" || role == "AXComboBox"
        if label.isEmpty, !editable, role != "AXCell" { return nil }
        return Element(id: id, element: node, role: role, label: label, value: secure || !editable ? nil : text, terminalText: sample?.status, foot: sample?.foot, secure: secure,
                       enabled: (get(kAXEnabledAttribute) as? Bool) ?? !checked,
                       frame: CGRect(x: (frame.minX - display.minX) / display.width, y: (frame.minY - display.minY) / display.height,
                                     width: frame.width / display.width, height: frame.height / display.height))
    }

    /// The wire form for the Host (`observe` data).
    var json: [String: Any] {
        let round = { (value: CGFloat) in (Double(value) * 10_000).rounded() / 10_000 }
        return [
            "app": app.map(Self.describe) ?? NSNull(),
            "window": windowTitle.map { ["title": $0] } ?? NSNull(),
            "elements": elements.map { item -> [String: Any] in
                var entry: [String: Any] = ["id": item.id, "role": item.role, "label": item.label, "enabled": item.enabled,
                                            "x": round(item.frame.minX), "y": round(item.frame.minY), "width": round(item.frame.width), "height": round(item.frame.height)]
                if item.secure { entry["secure"] = true } else if let value = item.value { entry["value"] = value }
                if let status = item.terminalText { entry["terminalText"] = status }
                if let foot = item.foot { entry["foot"] = foot }
                return entry
            },
            "truncated": truncated,
        ]
    }

    static func describe(_ app: NSRunningApplication) -> [String: Any] {
        ["name": app.localizedName ?? "", "bundleID": app.bundleIdentifier ?? "", "pid": Int(app.processIdentifier)]
    }

    /// A control's own name.
    static func name(_ node: AXUIElement) -> String {
        [kAXTitleAttribute, kAXDescriptionAttribute, kAXPlaceholderValueAttribute, kAXHelpAttribute].lazy.compactMap { string(node, $0) }.first { !$0.isEmpty } ?? ""
    }

    static func attribute(_ node: AXUIElement, _ name: String) -> AnyObject? {
        var value: AnyObject?
        return AXUIElementCopyAttributeValue(node, name as CFString, &value) == .success ? value : nil
    }

    /// What is asked of each element behind other work, but for its value.
    private static let asked = [kAXRoleAttribute, kAXSubroleAttribute, kAXPositionAttribute, kAXSizeAttribute, kAXTitleAttribute, kAXDescriptionAttribute,
                                kAXPlaceholderValueAttribute, kAXHelpAttribute, kAXEnabledAttribute, kAXChildrenAttribute]

    /// Several attributes with one question. Each question waits until the app has time for it, which on a busy computer is long for one behind others. Nothing where the app didn't answer in time.
    static func answers(_ node: AXUIElement, _ names: [String]) -> [String: AnyObject]? {
        var values: CFArray?
        let status = AXUIElementCopyMultipleAttributeValues(node, names as CFArray, AXCopyMultipleAttributeOptions(), &values)
        guard status != .cannotComplete else { return nil }
        guard status == .success, let values = values as? [AnyObject], values.count == names.count else { return [:] }
        // What an element doesn't have comes back as an error in its place.
        return Dictionary(uniqueKeysWithValues: zip(names, values).filter { !($0.1 is NSNull) && !(CFGetTypeID($0.1) == AXValueGetTypeID() && AXValueGetType($0.1 as! AXValue) == .axError) })
    }

    static func element(_ node: AXUIElement, _ name: String) -> AXUIElement? {
        guard let value = attribute(node, name), CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
        return (value as! AXUIElement)
    }

    static func string(_ node: AXUIElement, _ name: String) -> String? { attribute(node, name) as? String }

    /// The element's frame in global display points (top-left origin), or nil once it is gone.
    static func frame(of node: AXUIElement) -> CGRect? { frame(position: attribute(node, kAXPositionAttribute), size: attribute(node, kAXSizeAttribute)) }

    private static func frame(position: AnyObject?, size: AnyObject?) -> CGRect? {
        guard let position, let size,
              CFGetTypeID(position) == AXValueGetTypeID(), CFGetTypeID(size) == AXValueGetTypeID() else { return nil }
        var point = CGPoint.zero, extent = CGSize.zero
        guard AXValueGetValue(position as! AXValue, .cgPoint, &point), AXValueGetValue(size as! AXValue, .cgSize, &extent) else { return nil }
        return CGRect(origin: point, size: extent)
    }

    /// Decision 0071: the control that has focus (role, label and, unless it's secure, the start of its value), for what a step did, with the process
    /// it belongs to (the Host shows it only for the app in front, when the assistant may use that app).
    static func focusedSummary(visibleTerminal: Bool = false) -> [String: Any]? {
        let system = AXUIElementCreateSystemWide()
        AXUIElementSetMessagingTimeout(system, 1)
        guard let focused = element(system, kAXFocusedUIElementAttribute), let role = string(focused, kAXRoleAttribute) else { return nil }
        let named = [kAXTitleAttribute, kAXDescriptionAttribute, kAXPlaceholderValueAttribute, kAXHelpAttribute].lazy.compactMap { string(focused, $0) }.first { !$0.isEmpty }
        var summary: [String: Any] = ["role": role, "label": String((named ?? "").prefix(200))]
        var pid: pid_t = 0
        if AXUIElementGetPid(focused, &pid) == .success { summary["pid"] = Int(pid) }
        if string(focused, kAXSubroleAttribute) == kAXSecureTextFieldSubrole { summary["secure"] = true }
        else if visibleTerminal, role == kAXTextAreaRole, NSRunningApplication(processIdentifier: pid)?.bundleIdentifier == "com.apple.Terminal" {
            let sample = terminalSample(focused, limit: 200)
            summary["terminalText"] = sample.status
            summary["value"] = sample.text
        }
        else if let value = attribute(focused, kAXValueAttribute) as? String { summary["value"] = String(value.prefix(200)) }
        return summary
    }

    private static func terminalSample(_ node: AXUIElement, limit: Int, compact: Bool = false, behind: Bool = false) -> (text: String?, status: String, foot: String?) {
        guard let shown = terminalShows(node, behind: behind) else { return (nil, "unavailable", nil) }
        let sample = terminalExcerpt(shown.text, clipped: shown.clipped, limit: limit, compact: compact)
        return (sample.text, sample.status, terminalFoot(shown.text, compact: compact, status: sample.status))
    }

    /// Only where the excerpt isn't what stands there.
    static func terminalFoot(_ text: String, compact: Bool, status: String) -> String? {
        compact && status == "visible-tail" ? text.trimmingCharacters(in: .whitespacesAndNewlines) : nil
    }

    /// The newest 4,096 characters of what a terminal shows.
    static func terminalShows(_ node: AXUIElement, behind: Bool = false) -> (text: String, clipped: Bool)? {
        /// What is on the line of the window in front may be about to change; one behind it is only read.
        func inUse() -> Bool {
            var pid: pid_t = 0
            guard !IsSecureEventInputEnabled(), AXUIElementGetPid(node, &pid) == .success,
                  NSWorkspace.shared.frontmostApplication?.processIdentifier == pid,
                  let window = element(node, kAXWindowAttribute) else { return false }
            return element(AXUIElementCreateApplication(pid), kAXFocusedWindowAttribute) == window
                && element(AXUIElementCreateSystemWide(), kAXFocusedUIElementAttribute) == node
        }
        func visible() -> CFRange? {
            var range = CFRange()
            guard behind || inUse(), let value = attribute(node, kAXVisibleCharacterRangeAttribute), CFGetTypeID(value) == AXValueGetTypeID(),
                  AXValueGetValue(value as! AXValue, .cfRange, &range), range.location >= 0, range.length > 0,
                  let count = attribute(node, kAXNumberOfCharactersAttribute) as? Int, count >= range.length,
                  range.location <= count - range.length else { return nil }
            return range
        }
        guard let first = visible() else { return nil }
        let length = min(first.length, 4_096)
        var part = CFRange(location: first.location + first.length - length, length: length)
        var result: CFTypeRef?
        guard let range = AXValueCreate(.cfRange, &part),
              AXUIElementCopyParameterizedAttributeValue(node, kAXStringForRangeParameterizedAttribute as CFString, range, &result) == .success,
              let text = result as? String, text.utf16.count == length,
              let last = visible(), first.location == last.location, first.length == last.length else { return nil }
        return (text, first.length > length)
    }

    static func terminalExcerpt(_ text: String, clipped: Bool, limit: Int, compact: Bool) -> (text: String?, status: String) {
        var trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let partial = clipped || trimmed.utf16.count > limit
        if compact && partial {
            trimmed = trimmed.replacingOccurrences(of: #"(?m)^[ \t─━═┄┈╭╮╰╯┌┐└┘│┃\-]{8,}$"#, with: "", options: .regularExpression)
                .replacingOccurrences(of: #"[ \t]{8,}"#, with: "  ", options: .regularExpression)
                .trimmingCharacters(in: .whitespacesAndNewlines)
        }
        guard !trimmed.isEmpty else { return (nil, "unavailable") }
        return (String(decoding: trimmed.utf16.suffix(limit), as: UTF16.self), partial ? "visible-tail" : "visible")
    }

    static func showsInsertion(_ line: String, before: String, now: String) -> Bool {
        guard !line.isEmpty, now != before, let range = now.range(of: line, options: [.literal, .backwards]) else { return false }
        let rest = now.replacingCharacters(in: range, with: "")
        return terminalExcerpt(rest, clipped: now.utf16.count == 4_096, limit: 500, compact: true).text == before
    }

    func currentTerminalFocus(_ pid: pid_t?, target: AXUIElement?, starting: Bool, inserted: String? = nil) -> AXUIElement? {
        guard let app, app.processIdentifier == pid, app.bundleIdentifier == "com.apple.Terminal", app.isActive,
              let checkedWindow, Self.element(AXUIElementCreateApplication(app.processIdentifier), kAXFocusedWindowAttribute) == checkedWindow,
              let focused = Self.element(AXUIElementCreateSystemWide(), kAXFocusedUIElementAttribute),
              target == nil || target == focused, !IsSecureEventInputEnabled(),
              let item = elements.first(where: { $0.element == focused && $0.terminalText != nil && !$0.secure }),
              let current = Self.terminalSample(focused, limit: inserted == nil ? 500 : 4_096, compact: inserted == nil).text,
              !starting || current == item.value, !Self.focusIsSecure() else { return nil }
        if let inserted {
            guard let before = item.value, Self.showsInsertion(inserted, before: before, now: current) else { return nil }
        }
        return focused
    }

    /// The focused control's whole value, to tell whether typing or a key changed it (nil for a secure field, or none).
    static func focusedValue(visibleTerminal: Bool = false) -> String? {
        let system = AXUIElementCreateSystemWide()
        AXUIElementSetMessagingTimeout(system, 1)
        guard let focused = element(system, kAXFocusedUIElementAttribute), string(focused, kAXSubroleAttribute) != kAXSecureTextFieldSubrole else { return nil }
        var pid: pid_t = 0
        if visibleTerminal, string(focused, kAXRoleAttribute) == kAXTextAreaRole, AXUIElementGetPid(focused, &pid) == .success,
           NSRunningApplication(processIdentifier: pid)?.bundleIdentifier == "com.apple.Terminal" { return terminalSample(focused, limit: 500).text }
        return attribute(focused, kAXValueAttribute) as? String
    }

    /// Whether keyboard focus is in a password field, wherever it is. macOS doesn't tell other apps which control has focus in its own password prompts
    /// (Keychain, an administrator's approval), so one of those in front always counts.
    static func focusIsSecure(front: String? = NSWorkspace.shared.frontmostApplication?.bundleIdentifier) -> Bool {
        if front == "com.apple.SecurityAgent" || front == "com.apple.LocalAuthentication.UIAgent" { return true }
        let system = AXUIElementCreateSystemWide()
        AXUIElementSetMessagingTimeout(system, 1)
        guard let focused = element(system, kAXFocusedUIElementAttribute) else { return false }
        return string(focused, kAXSubroleAttribute) == kAXSecureTextFieldSubrole
    }
}

/// Decision 0303: what has to stand in a message box at the moment it is sent, so that nothing goes but what the assistant wrote. The Host has seen it before; between its look and the key the person may have come,
/// typed or gone to another tab. This is read right before the key or the click, with nothing in between.
nonisolated enum SendCheck {
    struct Field { let label, value: String; let focused: Bool }

    /// Words without spaces and invisible marks, with quotes, dashes and dots as they are typed: an app may put its own there. The Host compares in the same way (`own-words.ts`).
    static func bare(_ text: String) -> String {
        var out = String.UnicodeScalarView()
        for scalar in text.unicodeScalars where !CharacterSet.whitespacesAndNewlines.contains(scalar) && !["\u{200B}", "\u{FEFF}", "\u{2060}"].contains(scalar) {
            switch scalar {
            case "“", "”", "„": out.append("\"")
            case "‘", "’": out.append("'")
            case "-", "–", "—": if out.last != "-" { out.append("-") }
            case "…": out.append(contentsOf: "...".unicodeScalars)
            default: out.append(scalar)
            }
        }
        return String(out)
    }

    /// What was found nearest to a control: in the smallest part of its window that has any. What stands elsewhere, such as a document that is open beside a chat, isn't what a button there sends.
    /// `look`: what a part has, without the part inside it that was looked at before. `cut`: not all of it could be read, so something may be nearer.
    static func nearest<Node: Equatable, Item>(to control: Node, top: Node, parent: (Node) -> Node?, look: (_ part: Node, _ without: Node?) -> (items: [Item], cut: Bool)) -> (items: [Item], cut: Bool) {
        var part = control, inner: Node?
        while true {
            let found = look(part, inner)
            if found.cut || !found.items.isEmpty || part == top { return found }
            guard let next = parent(part) else { return ([], true) }
            (inner, part) = (part, next)
        }
    }

    /// How many letters `bare` leaves, counted as the Host counts them.
    static func letters(_ text: String) -> Int { bare(text).precomposedStringWithCanonicalMapping.utf16.count }

    /// A button that takes away something attached to a message. What it stands for goes with the words, and no text says so.
    static func removes(_ label: String) -> Bool { label.range(of: #"\bremove\b|移除|删除(?:附件|图片|文件)"#, options: [.regularExpression, .caseInsensitive]) != nil }

    /// How many of those stand with this box: in the smallest part of its window that has any button. Nothing where that couldn't be told.
    static func attached(to field: AXUIElement, in window: AXUIElement) -> Int? {
        var visits = 0
        let found = nearest(to: field, top: window, parent: { DesktopOutline.element($0, kAXParentAttribute) }) { part, without in
            LookPlace.sweep(part, first: { visits < 600 }, last: { false }) { node -> (item: String?, children: [AXUIElement]) in
                guard node != without else { return (nil, []) }
                visits += 1
                let button = DesktopOutline.string(node, kAXRoleAttribute) == kAXButtonRole
                return (button ? DesktopOutline.name(node) : nil, button ? [] : DesktopOutline.attribute(node, kAXChildrenAttribute) as? [AXUIElement] ?? [])
            }
        }
        return found.cut ? nil : found.items.filter(removes).count
    }

    static func searches(_ label: String) -> Bool { label.range(of: #"\b(?:search|filter|find)\b|搜索|查找|筛选"#, options: [.regularExpression, .caseInsensitive]) != nil }

    /// Return goes to the control with the focus, which has to hold these words and nothing else. A button may send what any box beside it holds, and another key what any of the window does.
    static func holds(_ drafts: [String], fields: [Field], key: Bool) -> Bool {
        let own = drafts.map(bare)
        guard let first = own.first, !first.isEmpty else { return false }
        if key { return fields.first(where: \.focused).map { bare($0.value) == first } ?? false }
        let filled = fields.filter { !searches($0.label) }.map { bare($0.value) }.filter { !$0.isEmpty }
        return filled.contains(first) && filled.allSatisfy(own.contains)
    }

    /// The box of an agent's program as the Host has seen it, still at the foot of the tab in front, under a title that names the same program.
    static func holds(_ box: String, end: String, shown: String?, title: String?) -> Bool {
        guard let shown, let title, !box.isEmpty, !end.isEmpty, title.hasSuffix(end), let at = shown.range(of: box, options: [.backwards, .literal]) else { return false }
        return shown[at.upperBound...].trimmingCharacters(in: .whitespacesAndNewlines).split(separator: "\n", omittingEmptySubsequences: false).count <= 5
    }

    /// The boxes beside one control, or of a whole window, in which something can be written, as they were found.
    struct Boxes { let id: String; let pid: pid_t; let window: AXUIElement; let fields: [AXUIElement] }
    /// What is about to be clicked, for a look away from the main actor.
    struct Control: @unchecked Sendable { let element: AXUIElement }

    static let roles: Set<String> = [kAXTextFieldRole, kAXTextAreaRole, kAXComboBoxRole]

    /// Whether something can be written there. A text that is only shown, such as a message of the chat, is no box. Where the app doesn't say, it is one.
    static func editable(_ node: AXUIElement) -> Bool {
        var settable = DarwinBoolean(true)
        return AXUIElementIsAttributeSettable(node, kAXValueAttribute as CFString, &settable) != .success || settable.boolValue
    }

    static func value(_ node: AXUIElement) -> String? { DesktopOutline.attribute(node, kAXValueAttribute) as? String }

    /// `boxes`: what was found for a click, or for a key that may send the whole window. The words are read last, with nothing between that and the key or the click.
    static func stands(_ expected: [String: Any], key: Bool, pid: pid_t?, boxes: [Boxes]) -> Bool {
        guard let pid, let app = NSWorkspace.shared.frontmostApplication, app.processIdentifier == pid else { return false }
        let root = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(root, 1)
        guard let window = DesktopOutline.element(root, kAXFocusedWindowAttribute) else { return false }
        if let box = expected["box"] as? String, let end = expected["end"] as? String {
            guard key, app.bundleIdentifier == "com.apple.Terminal", let focused = DesktopOutline.element(AXUIElementCreateSystemWide(), kAXFocusedUIElementAttribute) else { return false }
            return holds(box, end: end, shown: DesktopOutline.terminalShows(focused)?.text, title: DesktopOutline.string(window, kAXTitleAttribute))
        }
        guard let drafts = expected["drafts"] as? [String] else { return false }
        if key, expected["boxes"] == nil {
            guard let field = DesktopOutline.element(AXUIElementCreateSystemWide(), kAXFocusedUIElementAttribute), attached(to: field, in: window) == 0,
                  !DesktopOutline.focusIsSecure(), let value = DesktopOutline.focusedValue() else { return false }
            return holds(drafts, fields: [Field(label: "", value: value, focused: true)], key: true)
        }
        guard let id = expected["boxes"] as? String, let found = boxes.first(where: { $0.id == id && $0.pid == pid && $0.window == window }), found.fields.allSatisfy({ attached(to: $0, in: window) == 0 }) else { return false }
        // One that is gone holds nothing any more.
        return holds(drafts, fields: found.fields.map { Field(label: DesktopOutline.name($0), value: value($0) ?? "", focused: false) }, key: false)
    }
}
