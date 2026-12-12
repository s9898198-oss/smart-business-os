"""
把均祐企業的「公司費用」與「訂閱」匯出成一個檔案，給 BOS「均祐企業搬遷」頁上傳用。

  python -I export_expenses.py <brain.sqlite3 的備份複本> <輸出檔.json>

* 只讀：用唯讀模式開資料庫，不改任何東西。請拿「備份資料夾裡的複本」來跑。
* 不碰 keys.dat、.env，也不需要任何金鑰。
* AI 使用費與 AI 預算不匯出：AI 功能暫停中，原系統保留。
"""
import json
import sqlite3
import sys
from datetime import datetime, timezone


def main(src, out):
    con = sqlite3.connect("file:%s?mode=ro" % src, uri=True)
    con.row_factory = sqlite3.Row
    subs = [{"ref": r["id"], "name": r["name"] or "", "vendor": r["vendor"] or "", "amount": r["amount_minor"],
             "cycle": r["cycle"] if r["cycle"] in ("monthly", "yearly") else "monthly", "charge_day": r["charge_day"],
             "started_on": r["started_on"], "status": r["status"] if r["status"] in ("active", "paused") else "active",
             "assumed": bool(r["assumed"]), "note": r["note"] or ""} for r in con.execute("SELECT * FROM subscriptions ORDER BY name")]
    pays = []
    for r in con.execute("SELECT * FROM payments ORDER BY paid_on, created_at"):
        items = [{"label": i["label"] or "未命名", "amount": i["amount_minor"], "note": i["note"] or ""}
                 for i in con.execute("SELECT * FROM payment_items WHERE payment_id=? ORDER BY rowid", (r["id"],))]
        pays.append({"ref": r["id"], "kind": r["kind"] if r["kind"] in ("ad", "subscription", "topup", "other") else "other",
                     "vendor": r["vendor"] or "", "paid_on": r["paid_on"], "amount": r["amount_minor"],
                     "status": r["status"] if r["status"] in ("paid", "expected") else "paid",
                     "allocation": r["allocation"] if r["allocation"] in ("company", "case", "shared") else "company",
                     "case_ref": r["case_id"], "subscription_ref": r["subscription_id"], "assumed": bool(r["assumed"]),
                     "note": r["note"] or "", "items": items})
    paid = [p for p in pays if p["status"] == "paid"]
    data = {"kind": "junyo-expenses", "version": 1,
            "exported_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "counts": {"subscriptions": len(subs), "payments": len(pays), "paid": len(paid), "expected": len(pays) - len(paid),
                       "paid_amount": sum(p["amount"] for p in paid if p["kind"] != "topup"),
                       "items": sum(len(p["items"]) for p in pays)},
            "subscriptions": subs, "payments": pays}
    with open(out, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
    print(json.dumps({"out": out, "counts": data["counts"]}, ensure_ascii=False))


if __name__ == "__main__":
    if len(sys.argv) != 3:
        print(__doc__)
        sys.exit(2)
    main(sys.argv[1], sys.argv[2])
