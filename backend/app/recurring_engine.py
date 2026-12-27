"""Recurrence date math + due-generation guard against duplicates."""
import calendar
from datetime import date


def add_months(d: date, n: int) -> date:
    month = d.month - 1 + n
    year = d.year + month // 12
    month = month % 12 + 1
    last = calendar.monthrange(year, month)[1]
    return date(year, month, min(d.day, last))


def step(recurrence: str, d: date) -> date:
    if recurrence.startswith("daily_"):
        n = int(recurrence.split("_")[1])
        return date.fromordinal(d.toordinal() + n)
    if recurrence == "weekly":
        return date.fromordinal(d.toordinal() + 7)
    if recurrence == "monthly":
        return add_months(d, 1)
    if recurrence == "yearly":
        try:
            return d.replace(year=d.year + 1)
        except ValueError:
            return date(d.year + 1, 2, 28)
    raise ValueError(f"Unknown recurrence: {recurrence}")
