"""
把均祐企業的「知識」匯出成一個檔案，給 BOS 總平台「企業知識庫」頁下方的匯入上傳用。

  python -I export_knowledge.py <brain.sqlite3 的備份複本> <輸出檔.json>

* 只讀：用唯讀模式開資料庫，不改任何東西。請拿「備份資料夾裡的複本」來跑。
* 不碰 keys.dat、.env，也不需要任何金鑰。
* 帶過去的：標題、內容、什麼時候用、為什麼、結果、來源、狀態、驗證程度、標籤、歷史版本。
* 「機密」（只有平台負責人看得到）：均祐企業沒有開給業務（sales）看的，或敏感等級 L3、L4 的。
* 自動追訪的範例句（followup_examples）不匯出：AI 追訪暫停中，原系統保留，AI 階段再搬。
"""
import json
import sqlite3
import sys
from datetime import datetime, timezone

ORIGINS = ("user_decision", "user_idea", "user_experience", "ai_suggestion", "customer_reaction")


def cut(v, n):
    return (v or "")[:n]


def main(src, out):
    con = sqlite3.connect("file:%s?mode=ro" % src, uri=True)
    con.row_factory = sqlite3.Row
    tags, roles, sources, versions = {}, {}, {}, {}
    for r in con.execute("SELECT knowledge_id, tag FROM knowledge_tags ORDER BY tag"):
        tags.setdefault(r["knowledge_id"], []).append(cut(r["tag"], 40))
    for r in con.execute("SELECT knowledge_id, role FROM knowledge_access"):
        roles.setdefault(r["knowledge_id"], []).append(r["role"])
    for r in con.execute("SELECT * FROM knowledge_sources ORDER BY created_at"):
        sources.setdefault(r["knowledge_id"], []).append({
            "type": cut(r["source_type"], 40), "ref": cut(r["source_ref"], 300),
            "date": cut(r["source_date"], 30), "excerpt": cut(r["excerpt"], 1000)})
    for r in con.execute("SELECT * FROM knowledge_versions ORDER BY version"):
        try:
            snap = json.loads(r["snapshot"])
        except ValueError:
            snap = {"raw": cut(r["snapshot"], 8000)}
        versions.setdefault(r["knowledge_id"], []).append({
            "version": r["version"], "snapshot": snap, "change_reason": cut(r["change_reason"], 300), "at": r["created_at"]})

    items = []
    for r in con.execute("SELECT * FROM knowledge_items ORDER BY created_at, slug"):
        rid = r["id"]
        items.append({
            "ref": rid, "code": cut(r["slug"], 60), "title": cut(r["title"], 200), "content": cut(r["content"], 8000),
            "applies_when": cut(r["applies_when"], 1000), "rationale": cut(r["rationale"], 2000), "outcome": cut(r["outcome"], 2000),
            "origin": r["origin"] if r["origin"] in ORIGINS else "user_decision",
            "status": r["status"] if r["status"] in ("draft", "active", "retired") else "draft",
            "verification": r["verification"] if r["verification"] in ("unverified", "observed", "verified") else "unverified",
            "owner_only": "sales" not in roles.get(rid, []) or (r["sensitivity"] or "L1") in ("L3", "L4"),
            "confidence": r["confidence"], "version": r["version"] or 1,
            "created_at": r["created_at"], "updated_at": r["updated_at"], "approved_at": r["approved_at"],
            "tags": sorted(set(tags.get(rid, [])))[:20], "sources": sources.get(rid, [])[:20], "versions": versions.get(rid, []),
        })
    by = lambda s: sum(1 for i in items if i["status"] == s)
    data = {"kind": "junyo-knowledge", "version": 1,
            "exported_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "counts": {"items": len(items), "active": by("active"), "draft": by("draft"), "retired": by("retired"),
                       "owner_only": sum(1 for i in items if i["owner_only"]),
                       "tags": sum(len(i["tags"]) for i in items), "versions": sum(len(i["versions"]) for i in items)},
            "items": items}
    with open(out, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
    print(json.dumps({"out": out, "counts": data["counts"]}, ensure_ascii=False))


if __name__ == "__main__":
    if len(sys.argv) != 3:
        print(__doc__)
        sys.exit(2)
    main(sys.argv[1], sys.argv[2])
