"""Versioned public exercise reference, with insert-only per-account migration.

The upstream JSON is Unlicense; media is intentionally excluded. Translated
names and precise muscle mappings are LoopBody's own reference annotations.
Existing IDs, names, archived state, user annotations, MET and workout rows
are never replaced. Match complete normalized names/aliases, never substrings.
"""
from collections import defaultdict
from functools import lru_cache
import json
from pathlib import Path
import re
import unicodedata

from .db import connection
from .store import now

PATH = Path(__file__).resolve().parents[1] / "data" / "exercise-reference.json"


def key(value):
    return re.sub(r"\s+", "", unicodedata.normalize("NFKC", value or "").casefold())


def aliases(value):
    return [v.strip() for v in re.split(r"[、,，;；|]+", value or "") if v.strip()]


def english_alias(value):
    # Source names may contain comma separators; keep alias matching atomic.
    return re.sub(r"[,，;；|、]", " ", value).strip()


@lru_cache(maxsize=1)
def dataset():
    return json.loads(PATH.read_text(encoding="utf-8"))


@lru_cache(maxsize=1)
def by_id():
    return {row["id"]: row for row in dataset()["rows"]}


def lookup(reference_id):
    return by_id().get(reference_id)


def _merge_alias(old, values):
    seen = {key(v) for v in aliases(old)}
    result = old or ""
    for value in values:
        if not value or key(value) in seen:
            continue
        result += ("、" if result else "") + value
        seen.add(key(value))
    return result


# Verified equivalent existing variants (the original aliases and historical
# identities are kept separate; this only links public reference details).
REVIEWED_EXISTING = {
    "高位下拉":"Wide-Grip_Lat_Pulldown",
    "坐姿哑铃侧平举":"Seated_Side_Lateral_Raise",
    "站姿侧平举":"Side_Lateral_Raise",
    "站姿哑铃侧平举":"Side_Lateral_Raise",
    "站姿杠铃提拉":"Upright_Barbell_Row",
    "史密斯杠铃推肩":"Smith_Machine_Overhead_Shoulder_Press",
    "坐姿夹胸":"Butterfly",
    "器械夹胸":"Butterfly",
    "颈后臂屈伸":"Standing_Dumbbell_Triceps_Extension",
    "腕弯举":"Seated_Dumbbell_Palms-Up_Wrist_Curl",
    "龙门架绳索弯举":"Standing_Biceps_Cable_Curl",
    "跑步机坡走":"Walking_Treadmill",
    "跑步机爬坡":"Walking_Treadmill",
    "爬坡":"Walking_Treadmill",
}


def prepare(existing, references):
    """Produce changes without touching the DB. Existing IDs stay fixed.
    Ambiguous exact alias matches and archived rows are never re-created.
    """
    data = [dict(row) for row in existing]
    original = {row["id"]: dict(row) for row in data}
    names, alias_index, source_index = defaultdict(list), defaultdict(list), defaultdict(list)
    for row in data:
        names[key(row["name"])].append(row)
        if row.get("reference_id"):
            source_index[row["reference_id"]].append(row)
        for term in {key(x) for x in aliases(row.get("alias"))}:
            alias_index[term].append(row)

    conflicts, skipped_archived, added = [], [], []
    for ref in references:
        name, en = ref["name"], english_alias(ref["english"])
        nk = key(name)
        exact = names.get(nk, [])
        # A direct exact spelling wins over ambiguous normalized matches.
        literal = [row for row in exact if row["name"] == name]
        candidates = literal or exact or source_index.get(ref["id"], [])
        if not candidates:
            matches = alias_index.get(nk, []) + names.get(key(en), []) + alias_index.get(key(en), [])
            candidates = list({id(row): row for row in matches}.values())
        if len(candidates) > 1:
            conflicts.append(ref["id"])
            continue
        if candidates:
            row = candidates[0]
            if row.get("archived"):
                skipped_archived.append(ref["id"])
                continue
        else:
            row = {"id": None, "name": name, "alias": "", "muscle": "", "equipment": "",
                   "reference_id": None, "reference_imported": 1, "archived": 0}
            data.append(row)
            names[nk].append(row)
            added.append(row)
        if not row.get("reference_id"):
            row["reference_id"] = ref["id"]
            source_index[ref["id"]].append(row)
        # Keep source metadata separate; only fill unknown top-level fields.
        row["muscle"] = row.get("muscle") or ref["muscle"]
        row["equipment"] = row.get("equipment") or ref["equipment"]
        # Only introduce unambiguous complete aliases.
        values = []
        for value in [name if key(name) != key(row["name"]) else "", en]:
            k = key(value)
            if value and not any(other is not row for other in names.get(k, []) + alias_index.get(k, [])):
                values.append(value)
                if not any(other is row for other in alias_index[k]):
                    alias_index[k].append(row)
        row["alias"] = _merge_alias(row.get("alias"), values)
    refs = {ref["id"]:ref for ref in references}
    for row in data:
        if row["id"] is None or row.get("archived") or row.get("reference_id"):
            continue
        name = row["name"]
        # The existing names themselves unambiguously identify the broad
        # body region, irrespective of machine variant or precise technique.
        if not row.get("muscle"):
            known = {"器械单臂下拉":"背", "器械单边站姿划船":"背", "塔式器械推胸":"胸"}
            if name in known:
                row["muscle"] = known[name]
        # Historical treadmill variants may append speed/time; they keep ID.
        if re.match(r"^跑步机坡走[（(]",name):
            name = "跑步机坡走"
        ref = refs.get(REVIEWED_EXISTING.get(name))
        if ref:
            row["reference_id"] = ref["id"]
            row["muscle"] = row.get("muscle") or ref["muscle"]
            row["equipment"] = row.get("equipment") or ref["equipment"]
    updated = [row for row in data if row["id"] is not None and row != original[row["id"]]]
    return {"added": added, "updated": updated, "conflicts": conflicts, "archived": skipped_archived}


def seed(owner):
    """One atomic, resumable migration per account and dataset version."""
    library = dataset()
    marker = "exercise-reference:" + library["version"] + ":" + owner
    with connection() as conn:
        conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s,0))", ("catalog/" + owner + "/exercise",))
        if conn.execute("SELECT 1 FROM meta WHERE key=%s", (marker,)).fetchone():
            return {"skipped": True}
        existing = conn.execute("""SELECT id,name,alias,muscle,equipment,reference_id,reference_imported,archived
            FROM exercise WHERE owner_id=%s""", (owner,)).fetchall()
        plan = prepare(existing, library["rows"])
        with conn.cursor() as cur:
            cur.executemany("""INSERT INTO exercise(owner_id,name,alias,muscle,equipment,reference_id,reference_imported,created_at)
                VALUES (%s,%s,%s,%s,%s,%s,1,%s) ON CONFLICT(owner_id,name) DO NOTHING""",
                [(owner,r["name"],r["alias"],r["muscle"],r["equipment"],r["reference_id"],now()) for r in plan["added"]])
            cur.executemany("""UPDATE exercise SET alias=%s,
                muscle=COALESCE(NULLIF(muscle,''),%s), equipment=COALESCE(NULLIF(equipment,''),%s),
                reference_id=COALESCE(reference_id,%s)
                WHERE owner_id=%s AND id=%s AND archived=0""",
                [(r["alias"],r["muscle"],r["equipment"],r["reference_id"],owner,r["id"]) for r in plan["updated"]])
        result = {"added":len(plan["added"]), "updated":len(plan["updated"]),
                  "conflicts":plan["conflicts"], "archived":plan["archived"]}
        conn.execute("INSERT INTO meta(key,value) VALUES (%s,%s) ON CONFLICT DO NOTHING",
                     (marker,json.dumps(result,ensure_ascii=False)))
        return result


def detail(owner, name):
    """Reference instructions are loaded only when the user opens a detail."""
    with connection() as conn:
        row = conn.execute("SELECT reference_id FROM exercise WHERE owner_id=%s AND name=%s AND archived=0",
                           (owner,name)).fetchone()
    return lookup(row["reference_id"]) if row else None
