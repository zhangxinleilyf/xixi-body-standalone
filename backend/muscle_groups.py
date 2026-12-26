"""Fine-grained, owner-scoped training distribution. A set counts once per
involved muscle, and at most once per broad group in each mode. These are
exposure counts, not measurements of load, activation or hypertrophy.
"""
import csv
import json
import re
import unicodedata
from collections import defaultdict
from datetime import date
from functools import lru_cache
from pathlib import Path

MUSCLE_LABELS = {
    "chest": "胸大肌", "lats": "背阔肌", "upper_back": "菱形肌／中下斜方肌",
    "traps": "上斜方肌", "teres_major": "大圆肌", "teres_minor": "小圆肌", "lower_back": "竖脊肌",
    "front_delts": "三角肌前束", "side_delts": "三角肌中束", "rear_delts": "三角肌后束",
    "biceps": "肱二头肌／肱肌", "triceps": "肱三头肌", "forearms": "前臂",
    "abs": "腹直肌", "obliques": "腹斜肌", "glutes": "臀肌",
    "quads": "股四头肌", "hamstrings": "腘绳肌", "adductors": "大腿内收肌",
    "calves": "小腿", "hip_flexors": "髋屈肌",
}
GROUPS = {
    "chest": ("胸部", ("chest",)),
    "back": ("背部", ("lats", "upper_back", "traps", "teres_major", "teres_minor", "lower_back")),
    "legs": ("臀腿", ("glutes", "quads", "hamstrings", "adductors", "hip_flexors")),
    "shoulders": ("肩部", ("front_delts", "side_delts", "rear_delts")),
    "arms": ("手臂", ("biceps", "triceps", "forearms")),
    "core": ("核心", ("abs", "obliques")),
    "calves": ("小腿", ("calves",)),
}

# Explicit conventional-execution annotations, including common historical
# spellings. Exercise variations can change recruitment; user-defined
# selections override these defaults without changing other accounts.
_PROFILES = [
    ("卧推|上斜卧推|下斜卧推|哑铃卧推|上斜哑铃卧推|器械推胸|俯卧撑|史密斯上斜推胸|塔式器械推胸|塔式推胸", "chest", "triceps front_delts"),
    ("哑铃飞鸟|上斜哑铃飞鸟|绳索夹胸|蝴蝶机夹胸|器械夹胸|坐姿夹胸", "chest", "front_delts"),
    ("双杠臂屈伸", "chest triceps", "front_delts"),
    ("引体向上|高位下拉|反手窄距高位下拉|单臂器械下拉|器械单臂下拉|龙门架绳索单臂下拉|单臂龙门架绳索下拉", "lats", "biceps upper_back forearms"),
    ("杠铃划船|哑铃单臂划船|坐姿绳索划船|T杠划船|器械划船|器械单边划船|器械单边站姿划船|器械杠铃划船", "lats upper_back", "biceps rear_delts forearms"),
    ("宽距开肘划船|俯身开肘提拉|上斜俯身杠铃开肘提拉|上斜凳俯身杠铃开肘提拉|杠铃抱拉|抱拉", "rear_delts upper_back", "biceps traps lats"),
    ("直臂下压", "lats", "triceps abs"),
    ("面拉|坐姿面拉", "rear_delts upper_back", "traps"),
    ("硬拉", "glutes hamstrings lower_back", "quads adductors traps forearms abs"),
    ("罗马尼亚硬拉", "hamstrings glutes", "lower_back forearms abs"),
    ("相扑硬拉", "glutes quads adductors", "hamstrings lower_back traps forearms"),
    ("山羊挺身", "lower_back glutes", "hamstrings"),
    ("深蹲|前蹲|高脚杯深蹲|泽奇深蹲", "quads glutes", "adductors hamstrings abs lower_back"),
    ("相扑深蹲", "quads glutes adductors", "hamstrings abs"),
    ("腿举", "quads glutes", "adductors hamstrings"),
    ("腿屈伸", "quads", ""),
    ("腿弯举", "hamstrings", "calves"),
    ("保加利亚分腿蹲|箭步蹲", "quads glutes", "hamstrings adductors calves abs"),
    ("臀桥|杠铃臀推", "glutes", "hamstrings abs"),
    ("提踵|坐姿提踵", "calves", ""),
    ("髋内收器械", "adductors", ""),
    ("推举|哑铃肩推|哑铃推肩|阿诺德推举|器械肩推|史密斯推肩|史密斯杠铃推肩", "front_delts side_delts", "triceps traps"),
    ("侧平举|坐姿侧平举|坐姿哑铃侧平举|站姿侧平举|站姿哑铃侧平举", "side_delts", "traps"),
    ("前平举", "front_delts", "traps"),
    ("俯身飞鸟|反向蝴蝶机|坐姿哑铃飞鸟", "rear_delts", "upper_back traps"),
    ("耸肩", "traps", "forearms"),
    ("Y举|龙门架绳索Y举|龙门架绳索Y字侧平举", "side_delts upper_back", "front_delts traps"),
    ("杠铃提拉|站姿杠铃提拉|开肘哑铃提拉", "side_delts traps", "biceps forearms"),
    ("杠铃弯举|哑铃弯举|牧师凳弯举|坐姿哑铃弯举|龙门架绳索二头弯举|龙门架绳索弯举", "biceps", "forearms"),
    ("锤式弯举|坐姿哑铃锤式弯举|坐姿对握哑铃弯举", "biceps forearms", ""),
    ("绳索下压|仰卧臂屈伸|颈后臂屈伸", "triceps", ""),
    ("窄距卧推", "triceps", "chest front_delts"),
    ("腕弯举", "forearms", ""),
    ("卷腹", "abs", "obliques"),
    ("仰卧起坐|悬垂举腿", "abs hip_flexors", "obliques"),
    ("平板支撑", "abs obliques", "glutes front_delts"),
    ("侧平板", "obliques", "abs glutes"),
    ("俄罗斯转体", "obliques", "abs"),
    ("健腹轮", "abs", "obliques lats front_delts"),
    ("壶铃摆荡", "glutes hamstrings", "abs lower_back quads forearms"),
    ("农夫行走", "forearms traps", "abs obliques glutes calves"),
    # 有氧的肌群仍可在动作详情查看，但不加入正式力量训练组统计。
    ("跑步|快走|跑步机坡走|跑步机爬坡|爬坡", "quads calves glutes", "hamstrings abs"),
    ("单车", "quads glutes", "hamstrings calves"),
    ("划船机", "quads glutes upper_back lats", "hamstrings biceps forearms"),
    ("跳绳", "calves", "quads forearms"),
    ("椭圆机", "quads glutes", "calves hamstrings"),
    ("爬楼机", "quads glutes", "calves hamstrings"),
    ("游泳", "lats chest", "front_delts triceps abs glutes"),
    ("开合跳", "side_delts calves", "quads glutes"),
    ("波比跳", "quads chest", "triceps glutes front_delts abs"),
    ("战绳", "front_delts forearms", "traps abs biceps"),
]

# 无法仅从名称判定的历史记录：不猜测训练动作；可补录肌群后重算历史。
UNMAPPED_EXPLICIT = set()
CARDIO_EXTRA = {"跑步机坡走", "跑步机爬坡", "爬坡"}


def key(value):
    value = unicodedata.normalize("NFKC", value or "").casefold()
    # Historical cardio entries sometimes append time/speed to the label.
    value = re.sub(r"\(.*(?:分钟|km/h|坡度|min).*$", "", value)
    return re.sub(r"\s+", "", value).strip()


def _split_aliases(value):
    return [key(s.strip()) for s in re.split(r"[、,，;；|]", value or "") if s.strip()]


@lru_cache(maxsize=1)
def _catalog():
    names, aliases, cardio = {}, defaultdict(set), {key(v) for v in CARDIO_EXTRA}
    for group, main, supporting in _PROFILES:
        for name in group.split("|"):
            names[key(name)] = (tuple(main.split()), tuple(supporting.split()))
    path = Path(__file__).resolve().parents[1] / "data" / "exercise.csv"
    with path.open(encoding="utf-8", newline="") as file:
        for row in csv.DictReader(file):
            canonical = key(row["name"])
            if row.get("kind") == "有氧":
                cardio.add(canonical)
                cardio.update(_split_aliases(row["alias"]))
            for alias in _split_aliases(row["alias"]):
                if canonical in names:
                    aliases[alias].add(names[canonical])
    return names, {a: next(iter(values)) for a, values in aliases.items() if len(values) == 1}, cardio


def normalize_selection(primary=None, secondary=None):
    """Both null = automatic annotation. Explicit empty lists are valid for
    exercises with no tracked muscles; overlap, duplicate and unknown IDs fail.
    """
    if primary is None and secondary is None:
        return None, None
    if primary is None:
        raise ValueError("请先选择主要训练肌群")
    secondary = [] if secondary is None else secondary
    for selected in (primary, secondary):
        if not isinstance(selected, (list, tuple)) or any(not isinstance(x, str) or x not in MUSCLE_LABELS for x in selected):
            raise ValueError("肌群标记无效")
        if len(set(selected)) != len(selected):
            raise ValueError("肌群不能重复")
    if set(primary) & set(secondary):
        raise ValueError("主要与辅助肌群不能重复")
    if not primary and secondary:
        raise ValueError("请至少选择一个主要训练肌群")
    return list(primary), list(secondary)


def _lookup(row):
    explicit = row.get("primary_muscles")
    secondary = row.get("secondary_muscles")
    if explicit is not None or secondary is not None:
        try:
            return normalize_selection(explicit, secondary), "custom"
        except ValueError:
            return ([], []), "unmapped"
    names, aliases, _ = _catalog()
    name = key(row.get("name"))
    if name in UNMAPPED_EXPLICIT:
        return ([], []), "unmapped"
    result = names.get(name) or aliases.get(name)
    if not result:
        # Match complete aliases only, not fuzzy substrings like “卧推” within
        # “窄距卧推”. Multiple conflicting aliases require user confirmation.
        candidates = {result for alias in _split_aliases(row.get("alias"))
                      if (result := names.get(alias) or aliases.get(alias))}
        result = next(iter(candidates)) if len(candidates) == 1 else None
    if result:
        return result, "builtin"
    if row.get("reference_id"):
        from .exercise_reference import lookup
        reference = lookup(row["reference_id"])
        if reference and reference["primary"]:
            return (reference["primary"], reference["secondary"] or []), "reference"
    return ([], []), "unmapped"


def add_annotations(row):
    selected, source = _lookup(row)
    return {**row, "primary_muscles": list(selected[0]), "secondary_muscles": list(selected[1]),
            "muscle_status": "unmapped" if source == "unmapped" else "mapped", "muscle_source": source}


def is_cardio(row):
    _, _, cardio = _catalog()
    return row.get("muscle") == "有氧" or key(row.get("name")) in cardio


def summarize(entries):
    """entries: grouped official set rows, with `sets` and exercise metadata."""
    counts = {mode: {muscle: 0 for muscle in MUSCLE_LABELS} for mode in ("primary", "secondary")}
    groups = {mode: {group: 0 for group in GROUPS} for mode in counts}
    total = excluded = stretching = mapped = 0
    unknown = {}
    for row in entries:
        n = int(row["sets"])
        if n <= 0:
            continue
        if row.get("muscle") == "拉伸":
            stretching += n
            continue
        if is_cardio(row):
            excluded += n
            continue
        total += n
        annotated = add_annotations(row)
        if annotated["muscle_status"] == "unmapped":
            name = row["name"]
            unknown[name] = unknown.get(name, 0) + n
            continue
        mapped += n
        for mode in counts:
            ids = set(annotated[mode + "_muscles"])
            for muscle in ids:
                counts[mode][muscle] += n
            for group, (_, members) in GROUPS.items():
                if ids.intersection(members):
                    groups[mode][group] += n
    return {
        "muscles": counts, "groups": groups, "sets": total,
        "mappedSets": mapped, "unmappedSets": total-mapped, "excludedCardioSets": excluded, "excludedStretchSets": stretching,
        "unmappedExercises": [{"name": n, "sets": c} for n, c in
                              sorted(unknown.items(), key=lambda item: (-item[1], item[0]))],
    }


def update_annotations(owner, name, primary, secondary=None):
    """Update only the requested owner's existing catalog item (no create)."""
    selected = normalize_selection(primary, secondary)
    if selected[0] is None:
        raise ValueError("请明确选择肌群")
    from .db import connection
    with connection() as db:
        row = db.execute("""SELECT * FROM exercise
                           WHERE owner_id=%s AND name=%s AND archived=0 FOR UPDATE""", (owner, name)).fetchone()
        if not row:
            return None
        if row.get("public_exercise_id"):
            raise ValueError("公共动作肌群由管理员维护")
        if not is_cardio(row) and not selected[0]:
            raise ValueError("非有氧动作至少选择一个主要训练肌群")
        row = db.execute("""UPDATE exercise SET primary_muscles=%s::jsonb, secondary_muscles=%s::jsonb
                               WHERE owner_id=%s AND id=%s AND archived=0 RETURNING *""",
                         (json.dumps(selected[0]), json.dumps(selected[1]), owner, row["id"])).fetchone()
    return add_annotations(row)


def distribution(owner, begin, end):
    # Strict, bounded ISO dates, owner is supplied by authenticated request.
    start_date, end_date = date.fromisoformat(begin), date.fromisoformat(end)
    if start_date.isoformat() != begin or end_date.isoformat() != end or not 0 <= (end_date-start_date).days <= 365:
        raise ValueError("日期范围不正确或超过一年")
    from .store import rows
    records = rows("""
      SELECT e.name,e.alias,e.muscle,e.primary_muscles,e.secondary_muscles,e.reference_id,
             COUNT(*) AS sets
      FROM workout_set s
      JOIN workout w ON w.id=s.workout_id
      JOIN exercise e ON e.id=s.exercise_id
      WHERE w.owner_id=? AND e.owner_id=? AND w.local_date BETWEEN ? AND ?
            AND COALESCE(s.is_warmup,0)=0
      GROUP BY e.id,e.name,e.alias,e.muscle,e.primary_muscles,e.secondary_muscles,e.reference_id
    """, owner, owner, begin, end)
    return {"from": begin, "to": end, **summarize(records)}
