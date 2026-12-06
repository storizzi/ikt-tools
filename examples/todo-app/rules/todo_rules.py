"""The to-do app's rules, in Python. The same functions as todo_rules.js, with
the same (camelCase) names, so one .ikt file tests both: IKT emits a unit's
names exactly as written."""
import datetime

MAX_TITLE = 60


class TodoError(Exception):
    """What the rules raise. `.message` matches the JavaScript error's."""

    def __init__(self, message):
        super().__init__(message)
        self.message = message


def cleanTitle(title):
    """'  Buy   milk ' -> 'Buy milk'. Raises TodoError when nothing is left or it is too long."""
    if not isinstance(title, str):
        raise TodoError("title must be text")
    clean = " ".join(title.split())
    if clean == "":
        raise TodoError("title is empty")
    if len(clean) > MAX_TITLE:
        raise TodoError(f"title is longer than {MAX_TITLE} characters")
    return clean


def today():
    """Today's date as YYYY-MM-DD (UTC). Tests replace it with patch() or a mock."""
    return datetime.datetime.now(datetime.timezone.utc).date().isoformat()


def daysBetween(start, end):
    """Whole days from one YYYY-MM-DD date to another (negative when end is earlier)."""
    a = datetime.date.fromisoformat(start[:10])
    b = datetime.date.fromisoformat(end[:10])
    return (b - a).days


def labelForDays(days):
    if days < 0:
        return "overdue"
    if days == 0:
        return "due today"
    if days == 1:
        return "due tomorrow"
    return f"due in {days} days"


def dueLabel(due, done=False):
    """The label a todo shows. Calls today() by name, so a patched today() is obeyed."""
    if done:
        return "done"
    if not due:
        return "no due date"
    return labelForDays(daysBetween(today(), due))


def summary(todos):
    done = len([t for t in todos if t["done"]])
    return {"total": len(todos), "done": done, "open": len(todos) - done}
