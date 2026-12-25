"""Run before creating an annotated tag. Include only proven ancestors of HEAD."""
import json
from pathlib import Path
import re
import subprocess
import sys

TAG = re.compile(r"^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$")
if len(sys.argv)!=2 or not TAG.fullmatch(sys.argv[1]):
    raise SystemExit("usage: python scripts/update-release-ancestry.py 1.2.3")
new=sys.argv[1]
tags=subprocess.check_output(["git","tag","--list"],encoding="utf8").splitlines()
if new in tags:
    raise SystemExit("Refusing to update an existing tag")
tags=[tag for tag in tags if TAG.fullmatch(tag)]
path=Path(__file__).resolve().parents[1]/"data"/"release-ancestry.json"
data=json.loads(path.read_text(encoding="utf8")) if path.exists() else {}
data[new]=[tag for tag in tags if subprocess.run(["git","merge-base","--is-ancestor",tag+"^{commit}","HEAD"],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL).returncode==0]
path.write_text(json.dumps(data,ensure_ascii=False,indent=2)+"\n",encoding="utf8")
print("Verified ancestor tags:",len(data[new]))
