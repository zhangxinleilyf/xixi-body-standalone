"""User-approved convergence of two historical machine-row names.

Only the owner's own master-account history is migrated automatically. New
accounts seed the canonical name; existing member records stay untouched.
Source exercises are archived, not deleted; prior exercise ID and set index
are retained per moved set. No reps, weights, RPE, timing or notes are changed.
"""
from .db import connection
from .exercise_reference import aliases, key

CANONICAL = "器械划船"
OLD = ("器械单边划船", "器械杠铃划船")


def merge_master_rows(owner="master"):
    if owner != "master":
        return {"sets":0,"exercises":0,"skipped":"非本人账号"}
    with connection() as conn:
        conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s,0))", ("catalog/"+owner+"/exercise",))
        canonical = conn.execute("SELECT * FROM exercise WHERE owner_id=%s AND name=%s FOR UPDATE",
                                 (owner,CANONICAL)).fetchone()
        if not canonical or canonical["archived"]:
            return {"sets":0,"exercises":0,"skipped":"标准动作不存在或已归档"}
        old = conn.execute("""SELECT * FROM exercise WHERE owner_id=%s AND name=ANY(%s)
            AND archived=0 ORDER BY id FOR UPDATE""", (owner,list(OLD))).fetchall()
        if not old:
            return {"sets":0,"exercises":0}
        # Existing values verified locally all equal (5 MET, 背/器械). If another
        # deployment has different values, do not silently change energy data.
        if any(row["equipment"] != canonical["equipment"] or row["met"] != canonical["met"] for row in old):
            return {"sets":0,"exercises":0,"skipped":"历史动作器械或MET不一致，需人工核对"}
        ids = [row["id"] for row in old]
        target = canonical["id"]
        terms = aliases(canonical["alias"])
        seen = {key(term) for term in terms}
        for row in old:
            for term in [row["name"],*aliases(row["alias"])]:
                if key(term) not in seen:
                    terms.append(term)
                    seen.add(key(term))
        # Canonical row may have an explicit annotation; preserve it.
        # Every original row's custom annotation and fields also remain intact.
        conn.execute("""UPDATE exercise SET alias=%s,
            reference_id=COALESCE(reference_id,%s) WHERE owner_id=%s AND id=%s""",
            ("、".join(terms),"Leverage_Iso_Row",owner,target))
        moved=conn.execute("""WITH moving AS (
            SELECT s.id,s.exercise_id,s.set_index,
                COALESCE((SELECT MAX(existing.set_index) FROM workout_set existing
                    WHERE existing.workout_id=s.workout_id AND existing.exercise_id=%s),0)
                +ROW_NUMBER() OVER(PARTITION BY s.workout_id ORDER BY s.id) AS next_index
            FROM workout_set s JOIN workout w ON w.id=s.workout_id
            WHERE w.owner_id=%s AND s.exercise_id=ANY(%s)
        )
        UPDATE workout_set s SET exercise_id=%s,set_index=moving.next_index,
             merged_from_exercise_id=COALESCE(s.merged_from_exercise_id,moving.exercise_id),
             premerge_set_index=COALESCE(s.premerge_set_index,moving.set_index)
        FROM moving WHERE moving.id=s.id""",(target,owner,ids,target)).rowcount
        conn.execute("""UPDATE pr_event SET merged_from_exercise_id=COALESCE(merged_from_exercise_id,exercise_id),
            exercise_id=%s WHERE owner_id=%s AND exercise_id=ANY(%s)""",(target,owner,ids))
        conn.execute("""UPDATE exercise SET archived=1,merged_into_id=%s WHERE owner_id=%s AND id=ANY(%s)""",
                     (target,owner,ids))
        return {"sets":moved,"exercises":len(ids)}
