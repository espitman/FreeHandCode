import os
import runpy
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
skills = runpy.run_path(str(ROOT / "core" / "skills.py"))


def write(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


with tempfile.TemporaryDirectory() as temp:
    temp = Path(temp)
    home = temp / "home"
    project = temp / "project"
    write(home / ".codex/skills/alpha/SKILL.md", "---\nname: alpha\ndescription: User alpha\n---\nUser alpha body")
    write(home / ".claude/skills/beta/SKILL.md", "---\nname: beta\ndescription: >-\n  Beta folded\n  description\n---\nBeta body")
    write(home / ".codex/skills/.system/gamma/SKILL.md", "---\nname: gamma\ndescription: \"Gamma quoted\"\n---\nGamma body")
    write(home / ".codex/skills/delta/SKILL.md", "No frontmatter\nDelta body")
    write(project / ".claude/skills/alpha/SKILL.md", "---\nname: alpha\ndescription: Project alpha\n---\nProject alpha body")

    found = skills["discover"](str(project), home=str(home))
    names = [item["name"] for item in found]
    assert names == ["alpha", "beta", "delta", "gamma"], names
    alpha = next(item for item in found if item["name"] == "alpha")
    assert alpha["scope"] == "project" and alpha["description"] == "Project alpha"
    assert alpha["directory"].startswith(str(project))
    beta = next(item for item in found if item["name"] == "beta")
    assert beta["description"] == "Beta folded description", beta
    gamma = next(item for item in found if item["name"] == "gamma")
    assert gamma["description"] == "Gamma quoted", gamma

    body = {
        "model": "test",
        "messages": [
            {"role": "system", "content": "System prompt"},
            {"role": "assistant", "content": "Earlier"},
            {"role": "user", "content": "Use $alpha. and $gamma plus $missing"},
        ],
    }
    out = skills["with_skills"](body, str(project), home=str(home))
    assert out is not body
    user = out["messages"][2]["content"]
    assert "Project alpha body" in user and "Gamma body" in user and "$missing" in user
    assert "User alpha" not in user and "Beta body" not in user
    assert out["messages"][0]["content"] == "System prompt"
    assert out["messages"][1]["content"] == "Earlier"
    assert body["messages"][2]["content"] == "Use $alpha. and $gamma plus $missing"

    plain = {"messages": [{"role": "user", "content": "No skill here"}]}
    assert skills["with_skills"](plain, str(project), home=str(home)) is plain

    multi = {
        "messages": [
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": "Review with $beta"},
                    {"type": "image_url", "image_url": {"url": "data:image/png;base64,QQ=="}},
                ],
            }
        ]
    }
    out_multi = skills["with_skills"](multi, str(project), home=str(home))
    content = out_multi["messages"][0]["content"]
    assert isinstance(content, list) and content[0]["type"] == "text"
    assert "Beta body" in content[0]["text"]
    assert any(part.get("type") == "image_url" for part in content)
    assert len(content) == 3
    assert len(multi["messages"][0]["content"]) == 2

print("Skills passed")
