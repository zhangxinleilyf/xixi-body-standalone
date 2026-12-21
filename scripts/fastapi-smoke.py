"""Exercise the deployed API against a disposable PostgreSQL database."""

import json
import os
import subprocess
import unittest
from datetime import datetime
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from uuid import uuid4
from zoneinfo import ZoneInfo


API = "/api/plugins/xixi-body"


class FastApiSmoke(unittest.TestCase):
    def call(self, path, method="GET", data=None, status=200, headers=None, authenticated=True):
        outgoing = dict(headers or {})
        if authenticated:
            outgoing["Authorization"] = "Bearer " + os.environ["BODY_SMOKE_PASSWORD"]
        if data is not None:
            outgoing["Content-Type"] = "application/json"
            data = json.dumps(data, ensure_ascii=False).encode()
        request = Request(os.environ["BODY_SMOKE_URL"] + path, data, outgoing, method=method)
        try:
            result = urlopen(request, timeout=10)
        except HTTPError as error:
            result = error
        with result:
            raw = result.read()
            self.assertEqual(result.code, status, f"{method} {path}: {raw[:500]!r}")
            if "application/json" in result.headers.get("Content-Type", ""):
                return json.loads(raw)
            return raw

    def test_pairing_script(self):
        script = self.call("/oauth/pairing.js", authenticated=False)
        self.assertIn(b"poll();", script)
        subprocess.run(["node", "--check"], input=script, check=True, timeout=10)

    def test_login_photos(self):
        for scene in ("trail", "climb", "strength", "coast", "cycle", "stretch"):
            with self.subTest(scene=scene):
                image = self.call(f"/{scene}.webp", authenticated=False)
                self.assertEqual(image[:4], b"RIFF")
                self.assertEqual(image[8:12], b"WEBP")

    def test_frontend_and_security_contract(self):
        self.assertIn(b"app.js", self.call("/", authenticated=False))
        self.assertGreater(len(self.call("/app.js", authenticated=False)), 10000)
        self.assertEqual(self.call("/healthz", authenticated=False), {"ok": True})
        self.assertIsNone(self.call("/api/auth/session", authenticated=False)["user"])
        captcha = self.call("/api/auth/captcha", authenticated=False)
        self.assertTrue(captcha["image"].startswith("data:image/svg+xml;base64,"))
        self.call(API + "/profile", status=401, authenticated=False)
        self.call(API + "/profile", status=403, headers={"Origin": "http://example.invalid"})

    def test_record_and_settings_flow(self):
        today = datetime.now(ZoneInfo("Asia/Shanghai")).date()
        date = today.isoformat()
        sample = uuid4().hex[:10]
        self.call(API + "/target", "PUT", {"protected": False, "workoutRefill": False})
        profile = self.call(API + "/profile", "PATCH", {
            "sex": "male", "birth_year": today.year - 30, "height_cm": 175, "goal": "maintain", "weight_kg": 75
        })
        self.assertGreater(profile["target"]["kcal"], 1800)
        self.assertAlmostEqual(profile["target"]["protein"], 135)
        self.assertAlmostEqual(profile["target"]["fat"] * 9, profile["target"]["kcal"] * .25)
        self.assertEqual(profile["target"]["goalOffsets"], {"cut": 10, "maintain": 0, "bulk": 10})
        baseline = profile["target"]["kcal"]
        self.call(API + "/target", "PUT", {"goalOffsets": {"cut": 31, "maintain": 0, "bulk": 10}}, status=422)
        self.call(API + "/target", "PUT", {"goalOffsets": {"cut": 20, "maintain": -5, "bulk": 10}})
        self.assertAlmostEqual(self.call(API + "/profile")["target"]["kcal"], baseline * .95)
        self.assertAlmostEqual(self.call(API + "/profile", "PATCH", {"goal": "cut"})["target"]["kcal"], baseline * .8)
        self.assertAlmostEqual(self.call(API + "/profile", "PATCH", {"goal": "bulk"})["target"]["kcal"], baseline * 1.1)
        self.call(API + "/target", "PUT", {"goalOffsets": {"cut": 10, "maintain": 0, "bulk": 10}})
        self.assertAlmostEqual(self.call(API + "/profile", "PATCH", {"goal": "maintain"})["target"]["kcal"], baseline)
        for kind, payload in (
            ("water", {"ml": 500, "mode": "set"}),
            ("body", {"weight": 76, "waist": 79}),
            ("meals", {"meal": "lunch", "items": [{"name": "米饭", "unit": "g", "amount": 150}]}),
            ("workouts", {"title": "联调训练", "exercises": [{
                "name": "跑步", "muscle": "有氧", "sets": [{"weight": 0, "reps": 1, "note": "30 分钟"}]
            }]}),
        ):
            body = {"date": date, **payload}
            headers = {"Idempotency-Key": sample + "-" + kind}
            created = self.call("/api/v1/" + kind, "POST", body, 201, headers)
            self.assertEqual(self.call("/api/v1/" + kind, "POST", body, 200, headers), created)
        day = self.call(API + "/day")["day"]
        self.assertEqual(day["water"], 500)
        self.assertGreater(day["totals"]["kcal"], 0)
        self.assertGreater(day["burn"]["kcal"], 0)
        self.assertEqual(day["target"]["added"], 0)
        self.call(API + "/target", "PUT", {"workoutRefill": True})
        filled = self.call(API + "/day")["day"]
        self.assertEqual(filled["target"]["refillStatus"], "calculated")
        self.assertEqual(filled["target"]["added"], day["burn"]["refillBaseKcal"] * .5)
        self.assertAlmostEqual(filled["target"]["carbs"] - filled["baseTarget"]["carbs"],
                               filled["target"]["added"] / 4, delta=.055)
        self.assertEqual(filled["expenditure"]["tdee"], day["expenditure"]["tdee"])
        self.call(API + "/target", "PUT", {"refillFraction": .25})
        smaller = self.call(API + "/day")["day"]
        self.assertAlmostEqual(smaller["target"]["added"], day["burn"]["refillBaseKcal"] * .25, delta=.055)
        self.call(API + "/target", "PUT", {"refillFraction": 0})
        self.assertEqual(self.call(API + "/day")["day"]["target"]["added"], 0)
        self.call(API + "/target", "PUT", {"workoutRefill": True, "refillFraction": .5})
        from datetime import timedelta
        yesterday = (today - timedelta(days=1)).isoformat()
        self.call("/api/v1/body", "POST", {"date": yesterday, "weight": 76}, 201,
                  {"Idempotency-Key": sample + "-yesterday-weight"})
        lifting = {"date": yesterday, "title": "Duration " + sample,
                   "exercises": [{"name": "泽奇深蹲", "sets": [{"weight": 40, "reps": 8}]}]}
        self.call("/api/v1/workouts", "POST", lifting, 201, {"Idempotency-Key": sample + "-untimed"})
        before_duration = self.call(API + "/day?date=" + yesterday)["day"]
        self.assertEqual(before_duration["target"]["refillStatus"], "calculated")
        self.assertGreater(before_duration["target"]["added"], 0)
        self.call("/api/v1/workouts", "POST", {**lifting, "durationMinutes": 30},
                  201, {"Idempotency-Key": sample + "-timed"})
        after_duration = self.call(API + "/day?date=" + yesterday)["day"]
        self.assertEqual(after_duration["burn"]["minutes"], 30)
        self.assertGreater(after_duration["target"]["added"], 0)
        self.call(API + "/target", "PUT", {"weeklyPlan": [None] * 7}, status=422)
        self.call(API + "/target", "PUT", {"ratios": {"carbs": -1, "protein": 2, "fat": .8}}, status=422)
        ratios = {"carbs": 3, "protein": 2, "fat": .8}
        custom = self.call(API + "/target", "PUT", {"ratios": ratios})["target"]
        self.assertEqual(custom["mode"], "ratio")
        self.assertAlmostEqual(custom["protein"], 152)
        self.assertAlmostEqual(custom["kcal"], 2067.2)
        modified = self.call(API + "/profile", "PATCH", {"height_cm": 180, "weight_kg": 77})["target"]
        self.assertEqual(modified["ratios"], ratios)
        self.assertAlmostEqual(modified["protein"], 154)
        self.assertEqual(self.call(API + "/day")["day"]["target"]["added"], 0)
        self.call(API + "/target", "PUT", {"protected": True, "kcal": 999, "carbs": 240,
                                           "protein": 150, "fat": 60}, status=422)
        fixed = self.call(API + "/target", "PUT", {"protected": True, "carbs": 240.14,
                                                  "protein": 150.21, "fat": 60.04})["target"]
        self.assertEqual(fixed["mode"], "fixed")
        self.assertEqual((fixed["carbs"], fixed["protein"], fixed["fat"], fixed["kcal"]),
                         (240.1, 150.2, 60, 2101.2))
        manual = {"protected": True, "kcal": 2100, "carbs": 240, "protein": 150, "fat": 60}
        self.call(API + "/target", "PUT", manual)
        modified = self.call(API + "/profile", "PATCH", {"height_cm": 181, "weight_kg": 78})["target"]
        self.assertEqual({key: modified[key] for key in manual}, manual)
        self.assertEqual(modified["mode"], "fixed")
        self.assertEqual(self.call(API + "/target", "PUT", {"protected": False})["target"]["mode"], "auto")
        for endpoint in ("history", "workout", "week", "weight", "stats", "exercises", "food-library", "assessment"):
            self.assertTrue(self.call(API + "/" + endpoint)["ok"])
        draft = self.call(API + "/assessment/draft", "POST", {"range": "week"})
        self.assertTrue(draft["ok"])
        self.call(API + "/assessment", "POST", {"range": "week", "content": "联调复盘"}, 201)
        template = self.call("/api/v1/meal-templates", "POST", {
            "name": sample, "meal": "lunch", "date": date,
        }, 201)["template"]
        self.assertIn(template["id"], [item["id"] for item in self.call("/api/v1/meal-templates")["templates"]])
        self.call(f"/api/v1/meal-templates/{template['id']}", "DELETE", {})


if __name__ == "__main__":
    unittest.main()
