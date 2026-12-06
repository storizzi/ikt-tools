// The to-do app's rules as plain functions: no server, no HTTP, nothing to set up.
// rules/todo_rules.py is the same module in Python, with the same names, so one
// .ikt file can test both (see ikt/units/rules.ikt).

const MAX_TITLE = 60;

// What the rules throw. `message` says what is wrong, in words a user can read.
class TodoError extends Error {}

// "  Buy   milk " -> "Buy milk". Throws TodoError when nothing is left or it is too long.
function cleanTitle(title) {
  if (typeof title !== 'string') throw new TodoError('title must be text');
  const clean = title.trim().replace(/\s+/g, ' ');
  if (clean === '') throw new TodoError('title is empty');
  if (clean.length > MAX_TITLE) throw new TodoError(`title is longer than ${MAX_TITLE} characters`);
  return clean;
}

// Today's date as YYYY-MM-DD (UTC). Tests replace it with patch() to pin "today".
function today() {
  return new Date().toISOString().slice(0, 10);
}

// Whole days from one YYYY-MM-DD date to another (negative when `to` is earlier).
function daysBetween(from, to) {
  return Math.round((Date.parse(to.slice(0, 10)) - Date.parse(from.slice(0, 10))) / 86400000);
}

// The words for a number of days until a todo is due. The Swift and Kotlin
// versions in native/ are this function, ported line for line.
function labelForDays(days) {
  if (days < 0) return 'overdue';
  if (days === 0) return 'due today';
  if (days === 1) return 'due tomorrow';
  return `due in ${days} days`;
}

// The label a todo shows: "no due date", "overdue", "due today", ...
// It reads today() through module.exports, so a test that patches today() is obeyed.
function dueLabel(due, done = false) {
  if (done) return 'done';
  if (!due) return 'no due date';
  return labelForDays(daysBetween(module.exports.today(), due));
}

// How many todos there are, done and still open.
function summary(todos) {
  const done = todos.filter((t) => t.done).length;
  return { total: todos.length, done, open: todos.length - done };
}

module.exports = { MAX_TITLE, TodoError, cleanTitle, today, daysBetween, labelForDays, dueLabel, summary };
