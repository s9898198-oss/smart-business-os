"""
把均祐企業「粉專訊息」的歷史對話匯出成一個檔案，給 BOS「粉專訊息 → 匯入舊對話」上傳用。

  python -I export_inbox.py <brain.sqlite3 的備份複本> <輸出檔.json>

* 只讀：用唯讀模式開資料庫，不改任何東西。請拿「備份資料夾裡的複本」來跑，不要拿正在用的那一份。
* 不碰 keys.dat、.env，也不需要任何金鑰。
* 輸出檔裡有客人的對話內容，請當成客戶資料保管，上傳完可以刪掉。
* AI 草稿（draft_text）不匯出：AI 回覆暫停中，原系統保留。
"""
import json
import sqlite3
import sys
from datetime import datetime, timezone

STAGES = {"open", "later", "won", "lost", "stop"}


def main(src, out):
    con = sqlite3.connect("file:%s?mode=ro" % src, uri=True)
    con.row_factory = sqlite3.Row
    msgs = {}
    for m in con.execute(
            "SELECT contact_id, mid, direction, text, sent_at, by_system"
            " FROM contact_messages ORDER BY sent_at, created_at"):
        msgs.setdefault(m["contact_id"], []).append(
            [m["mid"], "out" if m["direction"] == "out" else "in", m["text"] or "",
             m["sent_at"], 1 if m["by_system"] else 0])
    threads = []
    counts = {"threads": 0, "messages": 0, "in": 0, "out": 0, "facebook": 0, "instagram": 0, "quoted": 0, "handoff": 0}
    for c in con.execute(
            "SELECT id, platform, psid, name, conv_id, status, quoted_at, handoff_at, followed_up, note"
            " FROM contacts ORDER BY first_seen"):
        if c["platform"] not in ("facebook", "instagram") or not c["psid"]:
            continue
        ms = msgs.get(c["id"], [])
        threads.append({
            "ref": c["id"], "platform": c["platform"], "psid": str(c["psid"]), "name": c["name"] or "",
            "conv_id": c["conv_id"] or "", "status": c["status"] if c["status"] in STAGES else "open",
            "quoted_at": c["quoted_at"], "handoff_at": c["handoff_at"], "followed_up": bool(c["followed_up"]),
            "note": c["note"] or "", "messages": ms,
        })
        counts["threads"] += 1
        counts[c["platform"]] += 1
        counts["messages"] += len(ms)
        counts["in"] += sum(1 for m in ms if m[1] == "in")
        counts["out"] += sum(1 for m in ms if m[1] == "out")
        counts["quoted"] += 1 if c["quoted_at"] else 0
        counts["handoff"] += 1 if c["handoff_at"] else 0
    cutoff = max((m[3] for t in threads for m in t["messages"]), default=None)
    data = {"kind": "junyo-inbox", "version": 1,
            "exported_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "cutoff": cutoff, "counts": counts, "threads": threads}
    with open(out, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
    # 只印數字，不印對話內容
    print(json.dumps({"out": out, "cutoff": cutoff, "counts": counts}, ensure_ascii=False))


if __name__ == "__main__":
    if len(sys.argv) != 3:
        print(__doc__)
        sys.exit(2)
    main(sys.argv[1], sys.argv[2])
