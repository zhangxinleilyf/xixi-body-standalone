"""Read-only tag notes: bundled historical snapshots plus public upstream tag metadata."""
import json
from pathlib import Path
import re
from urllib.parse import quote
from urllib.request import Request, urlopen

BASE = "https://api.github.com/repos/zhangxinleilyf/xixi-body-standalone"
BUNDLED = json.loads((Path(__file__).resolve().parents[1]/"data"/"release-notes.json").read_text(encoding="utf-8"))
MAX_MESSAGE=24000
SHA=re.compile(r"^[0-9a-f]{40}$")


def read_json(path):
    # Fixed trusted repository and paths; never follow a URL supplied by metadata.
    request=Request(BASE+path,headers={"Accept":"application/vnd.github+json",
        "User-Agent":"LoopBody-Release-Notes"})
    with urlopen(request,timeout=4) as response:
        raw=response.read(512*1024+1)
        if len(raw)>512*1024:
            raise ValueError("oversized metadata")
        return json.loads(raw)


def fetch(tag):
    target=read_json("/git/ref/tags/"+quote(tag,safe=""))["object"]
    sha=target["sha"]
    if not SHA.fullmatch(sha):
        raise ValueError("invalid tag SHA")
    if target["type"]=="tag":
        value=read_json("/git/tags/"+sha)
        commit=value["object"]["sha"]
        if value["object"]["type"]!="commit" or not SHA.fullmatch(commit):
            raise ValueError("invalid tag target")
        return {"tag":tag,"message":str(value.get("message") or "")[:MAX_MESSAGE],
                "date":value.get("tagger",{}).get("date"),"commit":commit[:12],"source":"tag"}
    if target["type"]=="commit":
        value=read_json("/git/commits/"+sha)
        return {"tag":tag,"message":str(value.get("message") or "")[:MAX_MESSAGE],
                "date":value.get("committer",{}).get("date"),"commit":sha[:12],"source":"commit"}
    raise ValueError("invalid tag type")

# Release manifests contain Git merge-base-verified ancestor tags. A missing tag
# intentionally means no ancestry claim; exact deployed tag still resolves.
def verified_ancestor_tags(tag):
    path=Path(__file__).resolve().parents[1]/"data"/"release-ancestry.json"
    try:
        return tuple(json.loads(path.read_text(encoding="utf8")).get(tag,[]))
    except (OSError,ValueError,TypeError):
        return ()
