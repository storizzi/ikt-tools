// The due-date rule from rules/todo_rules.js, ported to Kotlin for an Android app.
// Tested by ikt/native/todo-rules.ikt -> generated/kotlin/TodoRulesGeneratedTest.kt.
package com.example.todo

object TodoRules {
    fun maxTitle(): Int = 60

    fun titleFits(length: Int): Boolean = length > 0 && length <= maxTitle()

    fun labelForDays(days: Int): String = when {
        days < 0 -> "overdue"
        days == 0 -> "due today"
        days == 1 -> "due tomorrow"
        else -> "due in $days days"
    }

    fun doneShare(done: Int, total: Int): Double =
        if (total == 0) 0.0 else done.toDouble() / total.toDouble()
}
