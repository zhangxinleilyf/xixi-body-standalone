import base64, io, os, unittest
from uuid import uuid4
from unittest.mock import patch
from PIL import Image
from backend import db, mcp, api, agent_connections
from fastapi.testclient import TestClient
from backend.main import app

@unittest.skipUnless(os.getenv("MCP_TEST_DATABASE_URL"), "isolated database")
class SharedImages(unittest.TestCase):
    def test_public_permissions_and_insert_only(self):
        self.enterContext(patch.dict(os.environ, {"DATABASE_URL":os.environ["MCP_TEST_DATABASE_URL"]}))
        db.init_db()
        a,b=uuid4().hex,uuid4().hex
        with db.connection() as conn:
            for owner,role in [(a,"admin"),(b,"member")]:
                conn.execute("INSERT INTO standalone_user(owner_id,username,display_name,password_hash,role,created_at) VALUES(%s,%s,%s,'disabled',%s,0)",(owner,owner,owner,role))
            conn.execute("INSERT INTO public_exercise(name,created_at) VALUES(%s,0)",("test shared missing exercise",))
        self.enterContext(patch.object(api,"public_food_names",return_value={"test shared missing food":"test shared missing food"}))
        def call(name,args,owner=a,scope=("read","write")):
            return mcp.run_tool(owner,scope,{"name":name,"arguments":args})
        def missing(k):
            return call("list_missing_public_images",{"library":k})["structuredContent"]["items"]
        def names(owner,scope=("read","write")):
            return {x["name"] for x in mcp.tool_list(scope,owner)}
        self.assertNotIn("add_public_library_image",names(b))
        self.assertNotIn("add_public_library_image",names(a,("write",)))
        self.assertIn("add_public_library_image",names(a))
        self.assertTrue(call("list_missing_public_images",{"library":"exercise"}, b)["isError"])
        pic=io.BytesIO()
        Image.new("RGB",(160,160),"orange").save(pic,"PNG")
        data="data:image/png;base64,"+base64.b64encode(pic.getvalue()).decode()
        for library in ("exercise","food"):
            row=missing(library)[0]
            args={**row,"library":library,"image":data,"confirmed":True}
            self.assertTrue(call("add_public_library_image",args,b)["isError"])
            self.assertTrue(call("add_public_library_image",args,scope=("write",))["isError"])
            self.assertTrue(call("add_public_library_image",{**args,"name":"wrong"})["isError"])
            self.assertTrue(call("add_public_library_image",{**args,"image":"invalid"})["isError"])
            self.assertTrue(call("add_public_library_image",{**args,"confirmed":False})["isError"])
            saved=call("add_public_library_image",args)
            self.assertTrue(saved["structuredContent"]["added"],saved)
            self.assertFalse(call("add_public_library_image",args)["structuredContent"]["added"])
            self.assertNotIn(row,missing(library))
            with db.connection() as conn:
                table,key=("public_exercise_image","public_exercise_id") if library=="exercise" else ("public_food_image","food_key")
                self.assertTrue(conn.execute(f"SELECT 1 FROM {table} WHERE {key}=%s",(row["id"],)).fetchone())
                self.assertFalse(conn.execute(f"SELECT 1 FROM {table}_revision WHERE {key}=%s",(row["id"],)).fetchone())
        resource="https://example.test/loop-body/mcp/agent"
        self.enterContext(patch.dict(os.environ,{"BODY_MCP_PUBLIC_URL":resource,"BODY_PUBLIC_ORIGIN":"https://example.test","BODY_PUBLIC_MODE":"true","BODY_PASSWORD":"disposable-test-password-123456"}))
        with db.connection() as conn:
            _,admin_token=agent_connections.issue_connection(conn,a,"codex",["read","write"],resource)
            _,member_token=agent_connections.issue_connection(conn,b,"codex",["read","write"],resource)
            _,read_token=agent_connections.issue_connection(conn,a,"codex",["read"],resource)
            row=conn.execute("INSERT INTO public_exercise(name,created_at) VALUES(%s,0) RETURNING id",("test HTTP shared image",)).fetchone()
        pic=io.BytesIO()
        Image.frombytes("RGB",(250,250),os.urandom(250*250*3)).save(pic,"PNG")
        body={"library":"exercise","name":"test HTTP shared image","id":row["id"],"confirmed":True,
              "image":"data:image/png;base64,"+base64.b64encode(pic.getvalue()).decode()}
        # The authenticated image-only request size exception must work for >65 KiB.
        self.assertGreater(len(body["image"]),65536)
        client=self.enterContext(TestClient(app,base_url="https://example.test"))
        def rpc(token,method,params):
            return client.post("/mcp/agent",headers={"Authorization":"Bearer "+token,"Accept":"application/json, text/event-stream"},
                               json={"jsonrpc":"2.0","id":1,"method":method,"params":params})
        def http_names(token):
            return {x["name"] for x in rpc(token,"tools/list",{}).json()["result"]["tools"]}
        self.assertIn("add_public_library_image",http_names(admin_token))
        for token in [member_token,read_token]:
            self.assertNotIn("add_public_library_image",http_names(token))
            self.assertEqual(rpc(token,"tools/call",{"name":"add_public_library_image","arguments":body}).status_code,413)
        saved=rpc(admin_token,"tools/call",{"name":"add_public_library_image","arguments":body})
        self.assertTrue(saved.json()["result"]["structuredContent"]["added"],saved.text)
        with db.connection() as conn:
            conn.execute("UPDATE standalone_user SET role='member' WHERE owner_id=%s",(a,))
        self.assertTrue(call("list_missing_public_images",{"library":"food"})["isError"])
