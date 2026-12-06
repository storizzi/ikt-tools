// The due-date rule from rules/todo_rules.js, ported to Swift for an iOS app.
// Tested by ikt/native/todo-rules.ikt -> generated/swift/TodoRulesGeneratedTests.swift.
public enum TodoRules {
    public static func maxTitle() -> Int { 60 }

    public static func titleFits(length: Int) -> Bool { length > 0 && length <= maxTitle() }

    public static func labelForDays(days: Int) -> String {
        if days < 0 { return "overdue" }
        if days == 0 { return "due today" }
        if days == 1 { return "due tomorrow" }
        return "due in \(days) days"
    }

    public static func doneShare(done: Int, total: Int) -> Double {
        total == 0 ? 0 : Double(done) / Double(total)
    }
}
