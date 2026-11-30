"""Sri Lankan trading calendar shared by the engines."""

from __future__ import annotations

from datetime import date

#: Fixed-date public holidays (month, day) on which trading is expected to be low.
#: Poya and other lunar holidays move every year: callers pass those explicitly.
FIXED_HOLIDAYS: dict[tuple[int, int], str] = {
    (1, 1): "New Year's Day",
    (2, 4): "Independence Day",
    (4, 13): "Sinhala and Tamil New Year's Eve",
    (4, 14): "Sinhala and Tamil New Year",
    (4, 15): "the day after the Sinhala and Tamil New Year",
    (5, 1): "May Day",
    (12, 25): "Christmas Day",
}


def is_fixed_holiday(d: date) -> bool:
    return (d.month, d.day) in FIXED_HOLIDAYS
