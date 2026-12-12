"""
把均祐企業的「案件」與「交付逐件紀錄」匯出成一個檔案，給 BOS「均祐企業搬遷」頁上傳用。

  python -I export_cases.py <brain.sqlite3 的備份複本> <輸出檔.json>

* 只讀：用唯讀模式開資料庫，不改任何東西。請拿「備份資料夾裡的複本」來跑。
* 不碰 keys.dat、.env，也不需要任何金鑰。
* 測試用、已排除的案件不匯出（會列在 skipped）。
* 「平台排程成功」的交付紀錄不匯出：BOS 直接從 Post for Me／Buffer 讀那些貼文，再匯會算兩次。
"""
import json
import sqlite3
import sys
from datetime import date, datetime, timezone

PLAN = {2380000: (2, "品牌短影音｜方案一", 13), 3680000: (2, "品牌短影音｜方案二", 20),
        4980000: (3, "品牌短影音｜方案三", 30), 3999000: (3, "品牌短影音｜方案三（優惠價）", 30)}
MANUAL_NOTE = "你自己設定的"
AUTO_DELIVERY = "平台排程成功"


def months_between(a, b):
    try:
        x, y = date.fromisoformat(a), date.fromisoformat(b)
    except (TypeError, ValueError):
        return None
    n = (y.year - x.year) * 12 + (y.month - x.month)
    return n if 1 <= n <= 120 else None


def main(src, out):
    con = sqlite3.connect("file:%s?mode=ro" % src, uri=True)
    con.row_factory = sqlite3.Row
    cases, skipped = [], []
    for c in con.execute(
            "SELECT c.*, m.amount_minor, m.plan FROM cases c LEFT JOIN case_money m ON m.case_id = c.id ORDER BY c.signed"):
        if c["excluded"]:
            skipped.append({"ref": c["id"], "brand": c["brand"], "why": "已排除（測試用）"})
            continue
        amount = c["amount_minor"]
        plan = PLAN.get(amount)
        manual = (c["service_note"] or "") == MANUAL_NOTE
        months = months_between(c["service_start"], c["service_end"]) if c["service_start"] and c["service_end"] else None
        if months is None and plan:
            months = plan[0]
        try:
            holidays = [d for d in json.loads(c["holidays"] or "[]") if isinstance(d, str)]
        except ValueError:
            holidays = []
        cases.append({
            "ref": c["id"], "brand": (c["brand"] or "").strip(), "signed": c["signed"], "mode": c["mode"] or "calendar",
            "holidays": holidays, "work_days": 25, "due": c["due"], "r7": c["r7"], "r3": c["r3"],
            "service_start": c["service_start"], "service_end": c["service_end"], "service_manual": manual,
            "service_months": months, "amount_minor": amount, "title": plan[1] if plan else "社群代操",
            "deliverables": ([{"label": "短影音", "qty": plan[2]}, {"label": "圖文", "qty": plan[2]}] if plan else []),
            "done": bool(c["done"]), "note": c["note"] or "",
        })
    refs = {x["ref"] for x in cases}
    brand_case = {r["studio_brand"]: r["case_id"] for r in con.execute("SELECT studio_brand, case_id FROM delivery_links")}
    items, item_skipped = [], {"platform": 0, "no_case": 0}
    for r in con.execute("SELECT * FROM delivery_items ORDER BY made_at, title"):
        if (r["delivered_note"] or "") == AUTO_DELIVERY:
            item_skipped["platform"] += 1
            continue
        case_ref = brand_case.get(r["studio_brand"])
        if case_ref not in refs:
            item_skipped["no_case"] += 1
            continue
        made = (r["made_at"] or "")[:10]
        items.append({"ref": r["id"], "case_ref": case_ref, "kind": "video" if r["kind"] == "video" else "post",
                      "title": (r["title"] or "").strip(), "made_on": made if made.count("-") == 2 else None,
                      "delivered_on": r["delivered_on"], "note": r["delivered_note"] or ""})
    links = [{"account": r["channel"], "case_ref": r["case_id"]} for r in
             con.execute("SELECT channel, case_id FROM delivery_channel_links WHERE case_id IS NOT NULL") if r["case_id"] in refs]
    data = {"kind": "junyo-cases", "version": 1,
            "exported_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "counts": {"cases": len(cases), "skipped": len(skipped), "items": len(items),
                       "items_delivered": sum(1 for i in items if i["delivered_on"]),
                       "items_skipped_platform": item_skipped["platform"], "items_skipped_no_case": item_skipped["no_case"],
                       "account_links": len(links), "amount_minor": sum(c["amount_minor"] or 0 for c in cases)},
            "cases": cases, "skipped": skipped, "items": items, "account_links": links}
    with open(out, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
    print(json.dumps({"out": out, "counts": data["counts"]}, ensure_ascii=False))


if __name__ == "__main__":
    if len(sys.argv) != 3:
        print(__doc__)
        sys.exit(2)
    main(sys.argv[1], sys.argv[2])
