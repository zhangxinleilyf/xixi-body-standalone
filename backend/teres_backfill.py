"""Conservative additive migration for the two newly tracked teres muscles.

Reference movement instructions were reviewed against scapulohumeral anatomy:
https://www.ncbi.nlm.nih.gov/books/NBK580487/ (teres major)
https://www.ncbi.nlm.nih.gov/books/NBK513324/ (teres minor)
https://pubmed.ncbi.nlm.nih.gov/34136858/ (horizontal abduction)
The mapping is explicit, not a fuzzy search or a rule that labels all back work.
"""
import hashlib
import json
from functools import lru_cache

from psycopg.types.json import Jsonb

from . import exercise_reference, muscle_groups
from .db import connection

MAJOR = 'teres_major'
MINOR = 'teres_minor'
# Shoulder extension/adduction in pulldowns, pull-ups, rows, pullovers, etc.
MAJOR_IDS = frozenset('''Alternating_Kettlebell_Row Alternating_Renegade_Row
Band_Assisted_Pull-Up Bent-Arm_Barbell_Pullover Bent-Arm_Dumbbell_Pullover
Bent_Over_Barbell_Row Bent_Over_One-Arm_Long_Bar_Row Bent_Over_Two-Arm_Long_Bar_Row
Bent_Over_Two-Dumbbell_Row Bent_Over_Two-Dumbbell_Row_With_Palms_In Bodyweight_Mid_Row
Cable_Incline_Pushdown Cable_Internal_Rotation Chin-Up Close-Grip_Front_Lat_Pulldown
Dumbbell_Incline_Row Elevated_Cable_Rows Front_Raise_And_Pullover
Full_Range-Of-Motion_Lat_Pulldown Gironda_Sternum_Chins Gorilla_Chin_Crunch
Inverted_Row Inverted_Row_with_Straps Internal_Rotation_with_Band Kipping_Muscle_Up
Kneeling_High_Pulley_Row Kneeling_Single-Arm_High_Pulley_Row Leverage_High_Row
Leverage_Iso_Row London_Bridges Lying_Cambered_Barbell_Row Lying_T-Bar_Row
Mixed_Grip_Chin Muscle_Up One-Arm_Dumbbell_Row One-Arm_Kettlebell_Row
One-Arm_Long_Bar_Row One_Arm_Chin-Up One_Arm_Lat_Pulldown Pullups
Reverse_Grip_Bent-Over_Rows Rocky_Pull-Ups_Pulldowns Rope_Climb
Rope_Straight-Arm_Pulldown Seated_Cable_Rows Seated_One-arm_Cable_Pulley_Rows
Shotgun_Row Side_To_Side_Chins Sled_Row Smith_Machine_Bent_Over_Row
Straight-Arm_Dumbbell_Pullover Straight-Arm_Pulldown Straight_Bar_Bench_Mid_Rows
Suspended_Row T-Bar_Row_with_Handle Two-Arm_Kettlebell_Row Underhand_Cable_Pulldowns
V-Bar_Pulldown V-Bar_Pullup Weighted_Pull_Ups Wide-Grip_Decline_Barbell_Pullover
Wide-Grip_Lat_Pulldown Wide-Grip_Pulldown_Behind_The_Neck Wide-Grip_Rear_Pull-Up'''.split())
# Resistance external rotation directly targets the teres minor (with infraspinatus).
MINOR_PRIMARY_IDS = frozenset('External_Rotation External_Rotation_with_Band External_Rotation_with_Cable'.split())
# Horizontal abduction and external rotation; not all shoulder exercises.
MINOR_SECONDARY_IDS = frozenset('''Back_Flyes_-_With_Bands Barbell_Rear_Delt_Row
Bent_Over_Dumbbell_Rear_Delt_Raise_With_Head_On_Bench Cable_Rear_Delt_Fly
Cable_Rope_Rear-Delt_Rows Dumbbell_Lying_One-Arm_Rear_Lateral_Raise
Dumbbell_Lying_Rear_Lateral_Raise Face_Pull Incline_Bench_Pull Low_Pulley_Row_To_Neck
Lying_Rear_Delt_Raise Reverse_Flyes Reverse_Flyes_With_External_Rotation
Seated_Bent-Over_Rear_Delt_Raise Sled_Reverse_Flye'''.split())
# Exact local/legacy definitions, including canonical names of personal variants.
MAJOR_NAMES = '''高位下拉|器械下拉|器械高位下拉|器械单臂下拉|单臂器械下拉|龙门架绳索单臂下拉|单臂龙门架绳索下拉|器械划船|坐姿器械划船|胸托式器械划船|坐姿胸托划船|悍马器械划船|器械单边划船|器械单边站姿划船|器械杠铃划船|器械单臂划船|单边划船机|宽距器械划船|坐姿划船|T杆划船|单臂划船|哑铃划船|器械大剪刀下拉|大剪刀下拉|大剪刀下拉器械|大剪刀高位下拉|高位剪刀式下拉|剪刀式高位下拉|直臂下拉|龙门架直臂下压|绳索直臂下压'''.split('|')
MINOR_NAMES = '''坐姿面拉|绳索面拉|龙门架面拉|反向蝴蝶机|反向飞鸟|反向飞鸟机|后束蝴蝶机|蝴蝶机反向|俯身开肘提拉|宽距开肘划船|上斜俯身杠铃开肘提拉|上斜凳俯身杠铃开肘提拉|上斜凳俯身杠铃抬肘提拉|杠铃抱拉|抱拉|坐姿哑铃飞鸟|俯身侧平举|哑铃反向飞鸟'''.split('|')
# Exact references with absent original primary but unambiguous horizontal abduction.
REAR_BASE_IDS = {'Cable_Rope_Rear-Delt_Rows', 'Low_Pulley_Row_To_Neck'}
MARKER = 'public-exercise-teres-enrichment:v1'


@lru_cache(maxsize=1)
def _profiles():
    rows = exercise_reference.dataset()['rows']
    profiles = {}
    for ref in rows:
        rid = ref['id']
        if rid in MAJOR_IDS | MINOR_PRIMARY_IDS | MINOR_SECONDARY_IDS:
            profiles[(muscle_groups.key(ref['name']), ref['muscle'])] = (
                MAJOR if rid in MAJOR_IDS else MINOR,
                rid in MINOR_PRIMARY_IDS,
                rid in REAR_BASE_IDS,
            )
    for name in MAJOR_NAMES:
        profiles[(muscle_groups.key(name), '背')] = (MAJOR, False, False)
    # The large scissor pulldown emphasizes the latissimus and teres major.
    for name in ('器械大剪刀下拉','大剪刀下拉','大剪刀下拉器械','大剪刀高位下拉','高位剪刀式下拉','剪刀式高位下拉'):
        profiles[(muscle_groups.key(name), '背')] = (MAJOR, True, False)
    for name in MINOR_NAMES:
        for category in ('肩', '背'):
            profiles[(muscle_groups.key(name), category)] = (MINOR, False, False)
    return profiles


def recommendation(row):
    """Return only additive changed selection, never move or remove an existing ID."""
    profile = _profiles().get((muscle_groups.key(row['name']), row.get('muscle')))
    if not profile:
        return None
    target, primary_role, rear_base = profile
    before = muscle_groups.add_annotations(row)
    primary, secondary = list(before['primary_muscles']), list(before['secondary_muscles'])
    if target in primary or target in secondary:
        return None
    if not primary and rear_base and row.get('primary_muscles') is None and row.get('secondary_muscles') is None:
        primary = ['rear_delts', 'upper_back']
    if not primary_role and not primary:
        # Never fabricate a main muscle solely to attach an auxiliary label.
        return None
    (primary if primary_role else secondary).append(target)
    return muscle_groups.normalize_selection(primary, secondary)


def backfill_public():
    """One release migration; public catalogue and existing public projections only."""
    from . import public_exercises
    with connection() as conn:
        public_exercises.lock(conn, writes=True)
        if conn.execute('SELECT 1 FROM meta WHERE key=%s', (MARKER,)).fetchone():
            return
        updated_public = 0
        for row in conn.execute('SELECT * FROM public_exercise WHERE archived=0 ORDER BY id FOR UPDATE').fetchall():
            if selected := recommendation(row):
                conn.execute('UPDATE public_exercise SET primary_muscles=%s,secondary_muscles=%s WHERE id=%s',
                             (Jsonb(selected[0]), Jsonb(selected[1]), row['id']))
                updated_public += 1
        # Existing historical projections are snapshots. Do not replace them with
        # today's shared definition or touch an unlinked user's personal item.
        updated_projections = 0
        for row in conn.execute('SELECT * FROM exercise WHERE public_exercise_id IS NOT NULL ORDER BY id FOR UPDATE').fetchall():
            if selected := recommendation(row):
                conn.execute('UPDATE exercise SET primary_muscles=%s,secondary_muscles=%s WHERE id=%s',
                             (Jsonb(selected[0]), Jsonb(selected[1]), row['id']))
                updated_projections += 1
        conn.execute('INSERT INTO meta(key,value) VALUES (%s,%s)',
                     (MARKER, json.dumps({'public':updated_public,'projections':updated_projections})))


def personal_plan(owner, *, token=None):
    """Preview or apply matching private definitions of the authenticated owner.
    Archived private definitions are included only if still directly referenced by
    that owner's training history. The plan token protects against stale edits.
    """
    from fastapi import HTTPException
    with connection() as conn:
        rows = conn.execute('''SELECT e.* FROM exercise e WHERE e.owner_id=%s
            AND e.public_exercise_id IS NULL AND (e.archived=0 OR EXISTS (
            SELECT 1 FROM workout_set s JOIN workout w ON w.id=s.workout_id
            WHERE s.exercise_id=e.id AND w.owner_id=e.owner_id)) ORDER BY e.id'''
            + (' FOR UPDATE OF e' if token is not None else ''), (owner,)).fetchall()
        plan=[]
        for row in rows:
            if selected := recommendation(row):
                plan.append({'id':row['id'],'name':row['name'],
                             'before':[row['primary_muscles'],row['secondary_muscles']],
                             'primary':selected[0],'secondary':selected[1]})
        digest = hashlib.sha256(json.dumps([owner,plan],ensure_ascii=False,sort_keys=True).encode()).hexdigest()
        if token is not None:
            if token != digest:
                raise HTTPException(409,'动作标注已变化，请重新预览')
            for row in plan:
                conn.execute('''UPDATE exercise SET primary_muscles=%s,secondary_muscles=%s
                    WHERE owner_id=%s AND id=%s AND public_exercise_id IS NULL''',
                    (Jsonb(row['primary']),Jsonb(row['secondary']),owner,row['id']))
        return {'ok':True,'items':plan,'planToken':digest,'updated':len(plan) if token is not None else 0}
