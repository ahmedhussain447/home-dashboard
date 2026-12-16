// Exports incomplete Apple Reminders as JSON via EventKit (macOS only).
// Usage: swift scripts/export-reminders.swift > data/reminders.json
//   (run-local.sh compiles this once to .bin/export-reminders for speed)
// The first run asks for permission to access Reminders.
// The output is private: it is git-ignored and never deployed to GitHub Pages.
import EventKit
import Foundation

let store = EKEventStore()
let done = DispatchSemaphore(value: 0)
var granted = false

let onAccess: (Bool, Error?) -> Void = { ok, _ in granted = ok; done.signal() }
if #available(macOS 14.0, *) {
    store.requestFullAccessToReminders(completion: onAccess)
} else {
    store.requestAccess(to: .reminder, completion: onAccess)
}
done.wait()

guard granted else {
    FileHandle.standardError.write("Reminders access denied. Allow it in System Settings → Privacy & Security → Reminders.\n".data(using: .utf8)!)
    exit(2)
}

let iso = ISO8601DateFormatter()
var items: [[String: Any]] = []
let predicate = store.predicateForIncompleteReminders(withDueDateStarting: nil, ending: nil, calendars: nil)
store.fetchReminders(matching: predicate) { reminders in
    for r in reminders ?? [] {
        var item: [String: Any] = [
            "title": r.title ?? "",
            "list": r.calendar?.title ?? "",
            "priority": r.priority,
            "flagged": false,
            "allDay": false,
            "due": NSNull(),
        ]
        if let comps = r.dueDateComponents, let date = Calendar.current.date(from: comps) {
            item["due"] = iso.string(from: date)
            item["allDay"] = comps.hour == nil
        }
        items.append(item)
    }
    done.signal()
}
done.wait()

let payload: [String: Any] = ["updated": iso.string(from: Date()), "items": items]
let json = try JSONSerialization.data(withJSONObject: payload, options: [.prettyPrinted, .sortedKeys])
FileHandle.standardOutput.write(json)
