// Decision 0082 (12b): This iPhone's reminders as local notifications. The core hands over its pending reminders (soonest first) at every change and at
// each start; the earliest 64 are scheduled (iOS keeps at most 64 for an app), and the next ones as those pass and the app opens again. A tap opens This
// iPhone's workspace at the reminder's chat. Notifications are asked for when the first reminder is scheduled; the core hears the person's answer. A list
// counts as scheduled only once notifications were allowed for it, and when the app becomes active again (after the person turned them on in Settings,
// say), the latest list is scheduled.
import Foundation
import OSLog
import UserNotifications

nonisolated final class PhoneReminders: NSObject, UNUserNotificationCenterDelegate, @unchecked Sendable {
    static let shared = PhoneReminders(prefix: prefix, limit: limit)
    static let prefix = "ox-reminder-"
    static let limit = 64
    /// Decision 0085: an away space's reminders, a list of their own (by the space's id), which go off on this iPhone until its computer takes them.
    static let awayPrefix = "ox-away-"
    private static let awayLock = NSLock()
    nonisolated(unsafe) private static var aways: [UUID: PhoneReminders] = [:]
    static func away(_ id: UUID) -> PhoneReminders {
        awayLock.lock(); defer { awayLock.unlock() }
        if let list = aways[id] { return list }
        let list = PhoneReminders(prefix: "\(awayPrefix)\(id.uuidString.lowercased())-", limit: 16)
        aways[id] = list
        return list
    }
    /// This list's notifications' identifiers start with it; at most this many are scheduled.
    let prefix: String
    let limit: Int

    struct Reminder: Decodable, Equatable { let id: String; let title: String; let at: String; let url: String }

    /// Opens This iPhone's workspace at a hash ("#/c/12"); set by the app, called on the main actor.
    nonisolated(unsafe) var opens: ((String) -> Void)?
    /// Decision 0085: opens an away space's chat at a hash; set by the app on `shared` (the delegate), called on the main actor.
    nonisolated(unsafe) var opensAway: ((UUID, String) -> Void)?
    private let lock = NSLock()
    private var status = "unknown"
    /// The list scheduled while notifications were allowed, and the latest one the core sent.
    private var scheduled: String?
    private var latest: String?
    /// Schedulings run one after another, in the order the core sent them.
    private var chain: Task<Void, Never>?

    private init(prefix: String, limit: Int) {
        self.prefix = prefix
        self.limit = limit
        super.init()
        // By name: the constant is the main actor's, and this runs wherever `shared` is first used.
        NotificationCenter.default.addObserver(forName: Notification.Name("UIApplicationDidBecomeActiveNotification"), object: nil, queue: nil) { [weak self] _ in
            self?.resume()
        }
    }

    /// From the core's thread: schedules the list (unless it's the one already scheduled), asking for permission first if it must; then `done` gets
    /// whether notifications are allowed ("allowed", "denied" or "unknown").
    func set(_ json: String, done: @escaping @Sendable (String) -> Void) {
        lock.lock()
        latest = json
        let previous = chain
        chain = Task {
            await previous?.value
            if self.isScheduled(json) { await self.refreshStatus() } else { await self.schedule(json) }
            done(self.currentStatus())
        }
        lock.unlock()
    }

    /// The app is active again: notifications may have been turned on meanwhile, so the latest list is scheduled if it isn't yet.
    func resume() {
        lock.lock()
        guard let json = latest else { lock.unlock(); return }
        let previous = chain
        chain = Task {
            await previous?.value
            await self.refreshStatus()
            if self.currentStatus() == "allowed", !self.isScheduled(json) { await self.schedule(json) }
        }
        lock.unlock()
    }

    private func isScheduled(_ json: String) -> Bool { lock.lock(); defer { lock.unlock() }; return scheduled == json && status == "allowed" }
    private func currentStatus() -> String { lock.lock(); defer { lock.unlock() }; return status }

    static func date(_ text: String) -> Date? {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return fractional.date(from: text) ?? ISO8601DateFormatter().date(from: text)
    }

    /// The trigger for an instant: its date and time in UTC, so it fires at that moment wherever the iPhone is.
    static func trigger(_ date: Date) -> UNCalendarNotificationTrigger {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        var components = calendar.dateComponents([.year, .month, .day, .hour, .minute, .second], from: date)
        components.calendar = calendar
        components.timeZone = calendar.timeZone
        return UNCalendarNotificationTrigger(dateMatching: components, repeats: false)
    }

    /// The reminders to schedule: those still to come with a readable time, soonest first, at most 64 (an away space's list, 16).
    static func wanted(_ json: String, now: Date = Date(), limit: Int = limit) -> [(Reminder, Date)] {
        let list = (try? JSONDecoder().decode([Reminder].self, from: Data(json.utf8))) ?? []
        return Array(list.compactMap { item in date(item.at).flatMap { $0 > now ? (item, $0) : nil } }.sorted { $0.1 < $1.1 }.prefix(limit))
    }

    func schedule(_ json: String) async {
        let center = UNUserNotificationCenter.current()
        let list = (try? JSONDecoder().decode([Reminder].self, from: Data(json.utf8))) ?? []
        let wanted = Self.wanted(json, limit: limit)
        var settings = await center.notificationSettings()
        if settings.authorizationStatus == .notDetermined, !wanted.isEmpty {
            _ = try? await center.requestAuthorization(options: [.alert, .sound, .badge])
            settings = await center.notificationSettings()
        }
        record(settings.authorizationStatus)
        let pending = await center.pendingNotificationRequests().filter { $0.identifier.hasPrefix(prefix) }
        let identifiers = Set(wanted.map { prefix + $0.0.id })
        // Gone from the list, or no longer among the earliest 64: unscheduled. A changed one is replaced (same identifier).
        center.removePendingNotificationRequests(withIdentifiers: pending.map(\.identifier).filter { !identifiers.contains($0) })
        guard [.authorized, .provisional].contains(settings.authorizationStatus) else { lock.withLock { scheduled = nil }; return }
        let existing = Dictionary(pending.map { ($0.identifier, $0) }, uniquingKeysWith: { first, _ in first })
        var added = 0, failed = 0
        for (item, date) in wanted {
            let identifier = prefix + item.id
            if let request = existing[identifier], request.content.body == item.title, request.content.userInfo["url"] as? String == item.url,
               let next = (request.trigger as? UNCalendarNotificationTrigger)?.nextTriggerDate(), abs(next.timeIntervalSince(date)) < 1 { continue }
            let content = UNMutableNotificationContent()
            content.title = String(localized: "Reminder")
            content.body = item.title
            content.sound = .default
            content.threadIdentifier = "ox-reminders"
            content.userInfo = ["url": item.url]
            do { try await center.add(UNNotificationRequest(identifier: identifier, content: content, trigger: Self.trigger(date))); added += 1 }
            catch { failed += 1; Log.workspace.warning("reminder not scheduled: \(error.localizedDescription, privacy: .public)") }
        }
        // One that couldn't be added is tried again with the next list (or the same one sent again).
        lock.withLock { scheduled = failed == 0 ? json : nil }
        Log.workspace.info("reminders scheduled=\(wanted.count) of=\(list.count) added=\(added) list=\(self.prefix == Self.prefix ? "this-iphone" : "away", privacy: .public)")
    }

    private func record(_ value: UNAuthorizationStatus) {
        let text = value == .authorized || value == .provisional ? "allowed" : value == .denied ? "denied" : "unknown"
        lock.lock(); status = text; lock.unlock()
    }

    func refreshStatus() async { record(await UNUserNotificationCenter.current().notificationSettings().authorizationStatus) }

    /// Data controls › Delete everything: no reminder of This iPhone's is left scheduled or shown. Decision 0085: an away space gone, none of its.
    func removeAll() {
        let prefix = prefix
        lock.lock(); scheduled = nil; latest = nil; lock.unlock()
        UNUserNotificationCenter.current().getPendingNotificationRequests { requests in
            UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: requests.map(\.identifier).filter { $0.hasPrefix(prefix) })
        }
        UNUserNotificationCenter.current().getDeliveredNotifications { notifications in
            UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: notifications.map(\.request.identifier).filter { $0.hasPrefix(prefix) })
        }
        Log.workspace.info("reminders removed list=\(prefix == Self.prefix ? "this-iphone" : "away", privacy: .public)")
    }

    // MARK: UNUserNotificationCenterDelegate

    // The completion-handler forms: the async ones return off the main thread, and UIKit then calls on with the tap there and stops the app.

    /// While the app is open, a reminder still shows as a banner.
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        let identifier = notification.request.identifier
        completionHandler(identifier.hasPrefix(Self.prefix) || identifier.hasPrefix(Self.awayPrefix) ? [.banner, .list, .sound] : [])
    }

    /// A tap opens This iPhone's workspace where the reminder points: its chat, Todos, or (Remind me instead) the check it asks for. Both on the main thread.
    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler completionHandler: @escaping () -> Void) {
        let request = response.notification.request
        let mine = request.identifier.hasPrefix(Self.prefix) || request.identifier.hasPrefix(Self.awayPrefix)
        let target = mine ? (request.content.userInfo["url"] as? String).flatMap { $0.hasPrefix("#/") ? $0 : nil } : nil
        // Decision 0085: "ox-away-<space id>-<reminder>" is an away space's: it opens that chat.
        let space = request.identifier.hasPrefix(Self.awayPrefix) ? UUID(uuidString: String(request.identifier.dropFirst(Self.awayPrefix.count).prefix(36))) : nil
        let finish = Completion(call: completionHandler)
        DispatchQueue.main.async {
            if let target { if let space { self.opensAway?(space, target) } else { self.opens?(target) } }
            finish.call()
        }
    }

    private struct Completion: @unchecked Sendable { let call: () -> Void }
}
