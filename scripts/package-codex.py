"""Build a Codex plugin ZIP without copying credentials or local configuration."""

import argparse
import json
import re
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parents[1]


def build(origin, version):
    if not re.fullmatch(r"https://[a-zA-Z0-9.-]+(?::[0-9]{1,5})?(?:/[A-Za-z0-9_-]+)*", origin):
        raise ValueError("Expected an HTTPS deployment URL without credentials or query")
    if not re.fullmatch(r"(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)", version):
        raise ValueError("Use a major.minor.patch version")
    icon = (ROOT / "web/mark.png").read_bytes()
    if icon[:8] != b"\x89PNG\r\n\x1a\n" or icon[16:24] != bytes.fromhex("0000010000000100"):
        raise ValueError("Expected the 256 x 256 Loop Body PNG")
    manifest = {
        "name": "loop-body",
        "version": version,
        "description": "在 Codex 中查询和记录饮食、饮水、训练与身体指标。",
        "author": {"name": "Loop Body"},
        "license": "MIT",
        "mcpServers": "./.mcp.json",
        "interface": {
            "displayName": "Loop Body",
            "developerName": "Loop Body",
            "shortDescription": "记录饮食与训练，查看身体变化",
            "longDescription": "连接你的 Loop Body 账号，按天查看饮食、饮水和训练记录，回顾每周或每月的变化。授权新增权限后可添加记录。仅提供个人记录与统计。",
            "category": "Productivity",
            "capabilities": ["查询每日记录", "查看身体趋势", "汇总周月记录", "新增记录"],
            "websiteURL": origin,
            "defaultPrompt": ["今天记录了哪些食物？", "帮我汇总本周训练。", "查看近一个月的体重变化。"],
            "logo": "./assets/mark.png",
            "logoDark": "./assets/mark.png",
            "composerIcon": "./assets/mark.png",
            "composerIconDark": "./assets/mark.png",
        },
    }
    auth = {
        "type": "oauth",
        "authorizationUrl": origin + "/oauth/authorize",
        "tokenUrl": origin + "/oauth/token",
        "registrationUrl": origin + "/oauth/register",
        "authorizationServerBase": origin,
        "resource": origin + "/mcp/agent",
        "defaultScopes": ["read", "write"],
        "client": {"mode": "dcr"},
    }
    server = {"type": "streamable-http", "url": origin + "/mcp/agent", "extensions": {"com.openai": {"auth": auth}}}
    output = ROOT / "dist" / f"loop-body-{version}.zip"
    output.parent.mkdir(exist_ok=True)
    with ZipFile(output, "w", compression=ZIP_DEFLATED) as package:
        for name, payload in [(".codex-plugin/plugin.json", manifest),
                              (".mcp.json", {"mcpServers": {"loop_body": server}})]:
            package.writestr(name, json.dumps(payload, ensure_ascii=False, indent=2))
        package.writestr("assets/mark.png", icon)
    return output


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("origin", help="Public HTTPS base URL of the Loop Body deployment")
    parser.add_argument("--version", default="1.0.0")
    args = parser.parse_args()
    print(build(args.origin.rstrip("/"), args.version))
