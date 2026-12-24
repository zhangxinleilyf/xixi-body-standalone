from calendar import monthrange
from datetime import date
from .store import local_date, week_range

def review_period(period, anchor=None):
    today=local_date()
    anchor=anchor or today
    if period not in ("week","month") or not isinstance(anchor,str):
        raise ValueError("请选择周或月")
    parsed=date.fromisoformat(anchor)
    if anchor!=parsed.isoformat() or anchor>today:
        raise ValueError("不能选择未来日期")
    if period=="week":
        dates=week_range(anchor)
        start,end=dates["from"],dates["to"]
    else:
        start=anchor[:7]+"-01"
        end=anchor[:7]+f"-{monthrange(parsed.year,parsed.month)[1]:02d}"
    return start,min(end,today)
