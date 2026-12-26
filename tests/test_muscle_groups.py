"""Fine-grained muscle annotation and set-count contracts."""
import csv
import unittest
from pathlib import Path
from unittest.mock import patch

from backend import muscle_groups as m


class MuscleGroups(unittest.TestCase):
    def test_builtin_coverage(self):
        path = Path(__file__).resolve().parents[1] / "data" / "exercise.csv"
        with path.open(encoding="utf8", newline="") as file:
            entries = list(csv.DictReader(file))
        for row in entries:
            with self.subTest(row=row["name"]):
                tagged = m.add_annotations(row)
                self.assertEqual(tagged["muscle_status"], "mapped")
                self.assertTrue(tagged["primary_muscles"])
                self.assertTrue(set(tagged["primary_muscles"]) <= m.MUSCLE_LABELS.keys())
                self.assertFalse(set(tagged["primary_muscles"]) & set(tagged["secondary_muscles"]))

    def test_historical_names_and_exact_aliases(self):
        for label in ("杠铃卧推", "平板卧推", "哑铃推肩", "器械单臂下拉",
                      "龙门架绳索 Y 举", "单臂龙门架绳索下拉", "杠铃抱拉",
                      "坐姿哑铃飞鸟", "开肘哑铃提拉", "跑步机坡走（30 分钟，坡度15%）"):
            with self.subTest(label=label):
                self.assertEqual(m.add_annotations({"name":label})["muscle_status"], "mapped")
        self.assertEqual(m.add_annotations({"name":"窄距卧推"})["primary_muscles"],["triceps"])
        self.assertEqual(m.add_annotations({"name":"未知卧推式动作"})["muscle_status"], "unmapped")
        self.assertEqual(m.add_annotations({"name":"开肘划船"})["muscle_status"], "mapped")

    def test_custom_overrides_and_validation(self):
        row = {"name":"卧推","primary_muscles":["triceps"],"secondary_muscles":["chest"]}
        tagged = m.add_annotations(row)
        self.assertEqual(tagged["primary_muscles"],["triceps"])
        self.assertEqual(tagged["muscle_source"],"custom")
        self.assertEqual(m.normalize_selection(None,None),(None,None))
        self.assertEqual(m.normalize_selection([],[]),([],[]))
        self.assertEqual(m.normalize_selection(["chest"],None),(["chest"],[]))
        for p,s in [(["chest"],["chest"]),(["chest","chest"],[]),(["bad"],[]),([],["chest"]),(None,[]),("chest",[])]:
            with self.subTest(p=p,s=s), self.assertRaises(ValueError):
                m.normalize_selection(p,s)

    def test_summarize_dedup_groups_and_cardio(self):
        data = m.summarize([
            {"name":"卧推","sets":4},
            {"name":"器械肩推","sets":3},
            {"name":"自创动作","sets":2},
            {"name":"跑步机坡走（30 分钟，坡度 15%，5 km/h）","sets":1},
            {"name":"波比跳","sets":2},  # cardio despite broad 全身 classification
            {"name":"零组","sets":0},
        ])
        self.assertEqual(data["sets"],9)
        self.assertEqual(data["mappedSets"],7)
        self.assertEqual(data["unmappedSets"],2)
        self.assertEqual(data["excludedCardioSets"],3)
        self.assertEqual(data["muscles"]["primary"]["chest"],4)
        self.assertEqual(data["muscles"]["primary"]["front_delts"],3)
        self.assertEqual(data["muscles"]["primary"]["side_delts"],3)
        self.assertEqual(data["groups"]["primary"]["shoulders"],3)
        self.assertEqual(data["groups"]["secondary"]["arms"],7)
        self.assertEqual(data["unmappedExercises"],[{"name":"自创动作","sets":2}])

    def test_teres_labels_and_distinct_back_counts(self):
        self.assertEqual(m.MUSCLE_LABELS["teres_major"], "大圆肌")
        self.assertEqual(m.MUSCLE_LABELS["teres_minor"], "小圆肌")
        self.assertEqual(m.MUSCLE_LABELS["traps"], "上斜方肌")
        self.assertEqual(m.normalize_selection(["lats", "teres_major"], ["teres_minor", "traps"]),
                         (["lats", "teres_major"], ["teres_minor", "traps"]))
        counts = m.summarize([{"name": "器械大剪刀下拉", "sets": 3,
                               "primary_muscles": ["lats", "teres_major"],
                               "secondary_muscles": ["teres_minor", "traps"]}])
        self.assertEqual(counts["muscles"]["primary"]["teres_major"], 3)
        self.assertEqual(counts["muscles"]["secondary"]["teres_minor"], 3)
        self.assertEqual(counts["muscles"]["secondary"]["traps"], 3)
        self.assertEqual(counts["groups"]["primary"]["back"], 3)
        self.assertEqual(counts["groups"]["secondary"]["back"], 3)
        # No inferred reclassification of older annotations.
        self.assertEqual(m.summarize([{"name":"卧推","sets":3}])["muscles"]["primary"]["teres_major"], 0)

    def test_range_rejected_before_db(self):
        for start,end in [("2026-12-23","2026-12-22"),("2025-12-22","2026-12-23"),("20261221","2026-12-23")]:
            with self.subTest(start=start,end=end), self.assertRaises(ValueError):
                m.distribution("test",start,end)


if __name__ == "__main__":
    unittest.main()
