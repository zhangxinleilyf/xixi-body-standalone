"""Run inside the application image against disposable PostgreSQL."""
import base64
from io import BytesIO
import unittest
from uuid import uuid4

from fastapi import HTTPException
from PIL import Image

from backend import api, db, mcp


class LibraryTest(unittest.TestCase):
    def test_images(self):
        owner, other = str(uuid4()), str(uuid4())
        buf = BytesIO()
        Image.new("RGB", (960, 640), "blue").save(buf, "PNG")
        encoded = base64.b64encode(buf.getvalue()).decode()
        with db.connection() as conn:
            with conn.transaction(force_rollback=True):
                for account in (owner, other):
                    conn.execute("INSERT INTO standalone_user(owner_id,username,display_name,password_hash,role,created_at) "
                                 "VALUES (%s,%s,'test','disabled','member',0)", (account, account))
                    conn.execute("INSERT INTO food(name,owner_id,created_at,updated_at) VALUES ('TestMeal',%s,0,0)", (account,))
                    conn.execute("INSERT INTO exercise(name,owner_id,created_at) VALUES ('TestMove',%s,0)", (account,))
                for kind, name in (("food", "TestMeal"), ("exercise", "TestMove")):
                    def missing(user):
                        return mcp.run_tool(user, ["read"], {"name": "list_missing_images",
                            "arguments": {"library": kind, "query": name}})["structuredContent"]["total"]

                    def add(scope="write", image=encoded, target=name):
                        return mcp.run_tool(owner, [scope], {"name": "add_library_image",
                            "arguments": {"library": kind, "name": target, "imageBase64": image}})

                    self.assertEqual(missing(owner), 1)
                    self.assertTrue(add("read")["isError"])
                    self.assertTrue(add(image="AAAA")["isError"])
                    self.assertTrue(add(target="absent")["isError"])
                    self.assertTrue(add()["structuredContent"]["added"])
                    self.assertFalse(add()["structuredContent"]["added"])
                    self.assertEqual(missing(owner), 0)
                    self.assertEqual(missing(other), 1)
                    row = (api.food_catalog(owner, name, 1, "all")["foods"][0] if kind == "food"
                           else api.exercise_rows(owner, name)[0])
                    image_id = int(row["image"].split("/")[-1])
                    saved = api.library_image(image_id, {"owner_id": owner})
                    with Image.open(BytesIO(saved.body)) as result:
                        self.assertEqual((result.format, result.size), ("JPEG", (768, 512)))
                    with self.assertRaises(HTTPException) as denied:
                        api.library_image(image_id, {"owner_id": other})
                    self.assertEqual(denied.exception.status_code, 404)


if __name__ == "__main__":
    db.init_db()
    unittest.main()
