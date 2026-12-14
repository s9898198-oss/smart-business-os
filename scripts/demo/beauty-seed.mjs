// 美業示範資料（本機驗收截圖用）：一家 2～5 人的店、一家一人工作室、一家非美業商家（確認畫面不變）。
// 用法：set -a; . ./.env.local; set +a; node scripts/demo/beauty-seed.mjs
// 會先刪掉同名的示範商家與帳號再重建。所有帳號密碼都是 Demo-password-123。只能對本機資料庫執行。
import { createClient } from "@supabase/supabase-js";

const URL_ = process.env.NEXT_PUBLIC_SUPABASE_URL;
if (!/127\.0\.0\.1|localhost/.test(URL_ ?? "")) throw new Error("只能對本機 Supabase 執行");
const admin = createClient(URL_, process.env.SUPABASE_SECRET_KEY, { auth: { persistSession: false } });
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
const PW = "Demo-password-123";
const tz = (day, hm) => new Date(`${day}T${hm}:00+08:00`).toISOString();
const ymd = (d) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei" }).format(d);
const TODAY = process.env.SEED_DAY ?? ymd(new Date());   // 晚上跑種子資料時可指定明天（線上預約不收已過去的時間）
const addDays = (day, n) => { const d = new Date(day + "T12:00:00+08:00"); d.setUTCDate(d.getUTCDate() + n); return ymd(d); };
// 小晴每週休一天：排在種子日的四天後（種子日到第三天都有上班，哪一天跑都一樣）
const OFF_DAY = (new Date(TODAY + "T12:00:00+08:00").getUTCDay() + 4) % 7;
const must = (r, what) => { if (r.error) throw new Error(`${what}: ${r.error.message}`); return r.data; };

async function user(email, name) {
  const { data: list } = await admin.auth.admin.listUsers({ perPage: 1000 });
  const old = list.users.find((u) => u.email === email);
  if (old) await admin.auth.admin.deleteUser(old.id);
  const u = must(await admin.auth.admin.createUser({ email, password: PW, email_confirm: true, user_metadata: { full_name: name } }), "建立帳號");
  await admin.from("profiles").update({ full_name: name }).eq("id", u.user.id);
  return u.user.id;
}
async function signIn(email) {
  const c = createClient(URL_, anonKey, { auth: { persistSession: false } });
  must(await c.auth.signInWithPassword({ email, password: PW }), "登入");
  return c;
}
const roles = Object.fromEntries((must(await admin.from("roles").select("id, key").is("tenant_id", null), "角色")).map((r) => [r.key, r.id]));

async function tenant(slug, name, industry, modules) {
  await admin.from("tenants").delete().eq("slug", slug);
  const t = must(await admin.from("tenants").insert({ slug, name, industry_key: industry, status: "active", contact_phone: "02-2345-6789" }).select("id").single(), "建立商家");
  must(await admin.from("tenant_entitlements").insert(modules.map((m) => ({ tenant_id: t.id, module_key: m, expires_on: addDays(TODAY, 365) }))), "授權");
  return t.id;
}
const member = async (t, uid, role) => must(await admin.from("memberships").insert({ tenant_id: t, user_id: uid, role_id: roles[role] }), "成員");

// =====================================================================
// 1. 晴光美學（老闆、店長、兩位員工；美甲＋美睫）
// =====================================================================
const A = await tenant("demo-beauty", "晴光美學", "beauty", ["booking", "booking_page", "crm"]);
const uOwner = await user("beauty-owner@example.test", "林晴");
const uMgr = await user("beauty-manager@example.test", "小美");
const uAnan = await user("beauty-staff@example.test", "安安");
await member(A, uOwner, "owner"); await member(A, uMgr, "manager"); await member(A, uAnan, "staff");
const owner = await signIn("beauty-owner@example.test");

must(await owner.from("booking_settings").upsert({ tenant_id: A, public_enabled: true, address: "台北市大安區示範路 88 號 2 樓", rules_text: "遲到 15 分鐘以上可能需要改期。\n開始前 24 小時可以線上改期或取消。", min_notice_min: 60 }, { onConflict: "tenant_id" }), "設定");
const staff = must(await owner.from("staff_members").insert([
  { tenant_id: A, user_id: uOwner, display_name: "晴", title: "店長兼美甲師", sort_order: 1 },
  { tenant_id: A, user_id: uAnan, display_name: "安安", title: "美甲師", sort_order: 2 },
  { tenant_id: A, user_id: null, display_name: "小晴", title: "美睫師", sort_order: 3 },
]).select("id, display_name"), "人員");
const S = Object.fromEntries(staff.map((s) => [s.display_name, s.id]));
const shifts = [];
for (let d = 0; d < 7; d++) {
  shifts.push({ tenant_id: A, staff_id: S["晴"], weekday: d, start_time: "10:00", end_time: "21:00" });
  shifts.push({ tenant_id: A, staff_id: S["安安"], weekday: d, start_time: "10:00", end_time: "20:00" });
  if (d !== OFF_DAY) shifts.push({ tenant_id: A, staff_id: S["小晴"], weekday: d, start_time: "12:00", end_time: "21:00" });
}
must(await owner.from("staff_shifts").insert(shifts), "班表");
must(await owner.from("business_hours").insert(Array.from({ length: 7 }, (_, d) => ({ tenant_id: A, weekday: d, open_time: "10:00", close_time: "21:00" }))), "營業時間");
must(await owner.from("staff_time_off").insert({ tenant_id: A, staff_id: S["安安"], starts_at: tz(TODAY, "12:30"), ends_at: tz(TODAY, "13:30"), note: "午休" }), "休息");
const svc = must(await owner.from("booking_services").insert([
  { tenant_id: A, name: "手部單色", category: "美甲", duration_min: 90, buffer_min: 15, price: 120000, sort_order: 1, description: "含基礎修型、甘皮整理", is_addon: false },
  { tenant_id: A, name: "手部漸層", category: "美甲", duration_min: 120, buffer_min: 15, price: 160000, sort_order: 2, description: "", is_addon: false },
  { tenant_id: A, name: "足部保養", category: "美甲", duration_min: 60, buffer_min: 15, price: 100000, sort_order: 3, description: "", is_addon: false },
  { tenant_id: A, name: "睫毛嫁接｜自然款", category: "美睫", duration_min: 90, buffer_min: 10, price: 150000, sort_order: 4, description: "", is_addon: false },
  { tenant_id: A, name: "本店卸甲", category: "美甲", duration_min: 30, buffer_min: 0, price: 30000, description: "", is_addon: true, sort_order: 9 },
]).select("id, name"), "服務");
const V = Object.fromEntries(svc.map((s) => [s.name, s.id]));
must(await owner.from("service_staff").insert({ tenant_id: A, service_id: V["睫毛嫁接｜自然款"], staff_id: S["小晴"] }), "誰會做");
const bed = must(await owner.from("booking_resources").insert({ tenant_id: A, name: "美睫床", capacity: 1 }).select("id").single(), "設備");
must(await owner.from("service_resources").insert({ tenant_id: A, service_id: V["睫毛嫁接｜自然款"], resource_id: bed.id }), "設備");
const links = must(await owner.from("booking_links").insert([
  { tenant_id: A, label: "店家預約頁", channel: "direct", campaign: "", content_title: "", service_ids: [] },
  { tenant_id: A, label: "IG 短影音｜短甲選色", channel: "instagram", campaign: "12 月新客", content_title: "短甲做裸色", service_ids: [V["手部單色"]] },
  { tenant_id: A, label: "IG 廣告｜美睫新客體驗", channel: "ad", campaign: "12 月新客", content_title: "自然款嫁接", service_ids: [V["睫毛嫁接｜自然款"]] },
  { tenant_id: A, label: "官網預約按鈕", channel: "website", campaign: "", content_title: "", service_ids: [] },
]).select("id, code, label"), "連結");
const L = Object.fromEntries(links.map((l) => [l.label, l.code]));

let n = 0;
const book = async (c, staffName, day, hm, services, name, phone, note = "", source = "phone") => {
  const r = await c.rpc("book_appointment", { p_tenant: A, p_customer: null, p_new_name: name, p_new_phone: phone, p_staff: S[staffName], p_starts_at: tz(day, hm), p_services: services.map((s) => V[s]), p_note: note, p_idem: `seed-demo-${++n}`, p_source: source });
  return must(r, `預約 ${name} ${day} ${hm}`);
};
const online = async (code, staffName, day, hm, services, name, phone, email = "") => {
  const c = createClient(URL_, anonKey, { auth: { persistSession: false } });
  await c.rpc("public_booking_info", { p_code: code, p_count: true });
  return must(await c.rpc("public_book", { p_code: code, p_name: name, p_phone: phone, p_email: email, p_services: services.map((s) => V[s]), p_staff: staffName ? S[staffName] : null, p_starts_at: tz(day, hm), p_note: "", p_idem: `seed-online-${++n}-${Date.now()}` }), `線上預約 ${name}`);
};
const setStatus = async (ids, status) => must(await admin.from("appointments").update({ status }).in("id", ids), "狀態");

// 上次紀錄（兩週前、上週）
const lastWeek = addDays(TODAY, -7), twoWeeks = addDays(TODAY, -14);
const p1 = await book(owner, "晴", twoWeeks, "16:30", ["手部單色"], "林小姐", "0912-111-222", "喜歡短甲、裸色；左手無名指容易斷");
const p2 = await book(owner, "安安", lastWeek, "17:00", ["手部漸層", "本店卸甲"], "許小姐", "0933-222-333", "粉紫漸層，下次想試貓眼");
await setStatus([p1.id, p2.id], "done");

// 今天
const done = [];
done.push((await book(owner, "晴", TODAY, "10:00", ["手部單色"], "黃小姐", "0910-000-001")).id);
done.push((await book(owner, "晴", TODAY, "13:00", ["手部漸層"], "蔡小姐", "0910-000-002", "", "walk_in")).id);
done.push((await book(owner, "安安", TODAY, "11:00", ["足部保養"], "張小姐", "0910-000-003", "", "line")).id);
done.push((await book(owner, "安安", TODAY, "14:00", ["手部單色"], "劉小姐", "0910-000-004")).id);
done.push((await book(owner, "小晴", TODAY, "12:00", ["睫毛嫁接｜自然款"], "楊小姐", "0910-000-005", "", "instagram")).id);
await setStatus(done, "done");
await book(owner, "晴", TODAY, "17:00", ["手部單色", "本店卸甲"], "林小姐", "0912111222", "這次想加卸甲");
const cancelMe = await book(owner, "晴", TODAY, "19:15", ["手部單色"], "陳小姐", "0910-000-006");
await owner.rpc("set_appointment_status", { p_id: cancelMe.id, p_status: "cancelled", p_reason: "顧客臨時加班" });
await book(owner, "安安", TODAY, "16:30", ["手部單色"], "許小姐", "0933222333", "想試貓眼");
await book(owner, "小晴", TODAY, "17:30", ["睫毛嫁接｜自然款"], "周小姐", "0910-000-007");
// 線上預約（要店家確認的一筆、直接成立的幾筆）
await owner.from("booking_settings").update({ online_requires_confirm: true }).eq("tenant_id", A);
await online(L["IG 短影音｜短甲選色"], "安安", TODAY, "18:15", ["手部單色"], "吳小姐", "0955-123-456");
await owner.from("booking_settings").update({ online_requires_confirm: false }).eq("tenant_id", A);
await online(L["IG 廣告｜美睫新客體驗"], "小晴", TODAY, "19:30", ["睫毛嫁接｜自然款"], "鄭小姐", "0966-234-567");
// 這個月其他天（來源統計）
const d1 = addDays(TODAY, 1), d2 = addDays(TODAY, 2), d3 = addDays(TODAY, 3);
await online(L["IG 短影音｜短甲選色"], null, d1, "11:00", ["手部單色"], "郭小姐", "0977-000-111");
await online(L["IG 短影音｜短甲選色"], null, d1, "15:00", ["手部單色", "本店卸甲"], "何小姐", "0977-000-222");
await online(L["IG 短影音｜短甲選色"], null, d2, "13:00", ["手部單色"], "羅小姐", "0977-000-333");
await online(L["IG 廣告｜美睫新客體驗"], null, d2, "14:00", ["睫毛嫁接｜自然款"], "謝小姐", "0977-000-444");
await online(L["官網預約按鈕"], null, d3, "10:30", ["足部保養"], "葉小姐", "0977-000-555");
await online(L["店家預約頁"], null, d3, "16:00", ["手部漸層"], "林小姐", "0912-111-222");
const c1 = await online(L["IG 廣告｜美睫新客體驗"], null, d3, "13:00", ["睫毛嫁接｜自然款"], "蘇小姐", "0977-000-666");
await createClient(URL_, anonKey, { auth: { persistSession: false } }).rpc("public_cancel", { p_token: c1.token });
await book(owner, "晴", d1, "18:00", ["手部單色"], "游小姐", "0977-000-777", "", "line");

// =====================================================================
// 2. 小林美甲工作室（一人工作室）
// =====================================================================
const B = await tenant("demo-solo", "小林美甲工作室", "beauty", ["booking", "booking_page", "crm"]);
const uSolo = await user("solo-owner@example.test", "小林");
await member(B, uSolo, "owner");
const solo = await signIn("solo-owner@example.test");
must(await solo.from("booking_settings").upsert({ tenant_id: B, public_enabled: true, address: "新北市板橋區示範街 6 號", online_requires_confirm: true }, { onConflict: "tenant_id" }), "設定");
const me = must(await solo.from("staff_members").insert({ tenant_id: B, user_id: uSolo, display_name: "小林", title: "美甲師" }).select("id").single(), "人員");
must(await solo.from("staff_shifts").insert([0, 2, 3, 4, 5, 6].map((d) => ({ tenant_id: B, staff_id: me.id, weekday: d, start_time: "11:00", end_time: "21:00" })).concat(new Date(TODAY + "T12:00:00+08:00").getUTCDay() === 1 ? [{ tenant_id: B, staff_id: me.id, weekday: 1, start_time: "11:00", end_time: "21:00" }] : [])), "班表");
const sv2 = must(await solo.from("booking_services").insert([
  { tenant_id: B, category: "", name: "手部單色", duration_min: 90, buffer_min: 15, price: 100000, description: "", is_addon: false },
  { tenant_id: B, category: "", name: "手部造型", duration_min: 150, buffer_min: 15, price: 180000, description: "", is_addon: false },
  { tenant_id: B, category: "", name: "卸甲", duration_min: 30, buffer_min: 0, price: 30000, description: "", is_addon: true },
]).select("id, name"), "服務");
const V2 = Object.fromEntries(sv2.map((s) => [s.name, s.id]));
const link2 = must(await solo.from("booking_links").insert({ tenant_id: B, label: "店家預約頁", channel: "direct" }).select("code").single(), "連結");
const b2 = async (hm, svcs, name, phone, note = "") => must(await solo.rpc("book_appointment", { p_tenant: B, p_customer: null, p_new_name: name, p_new_phone: phone, p_staff: me.id, p_starts_at: tz(TODAY, hm), p_services: svcs.map((s) => V2[s]), p_note: note, p_idem: `seed-solo-demo-${++n}`, p_source: "instagram" }), "預約");
const s1 = await b2("11:00", ["手部單色"], "Amy", "0921-000-001");
await setStatus([s1.id], "done");
await b2("16:00", ["手部造型", "卸甲"], "Vivi", "0921-000-002", "IG 私訊約的，想做跟貼文一樣的款式");
await b2("19:30", ["手部單色"], "小芳", "0921-000-003");
const c2 = createClient(URL_, anonKey, { auth: { persistSession: false } });
must(await c2.rpc("public_book", { p_code: link2.code, p_name: "Joyce", p_phone: "0921-000-004", p_email: "", p_services: [V2["手部單色"]], p_staff: null, p_starts_at: tz(addDays(TODAY, 1), "14:00"), p_note: "", p_idem: `seed-solo-online-${Date.now()}` }), "線上");

// =====================================================================
// 3. 非美業商家（行銷公司）：確認首頁、選單完全沒變
// =====================================================================
const C = await tenant("demo-other", "示範行銷公司", "marketing_social", ["crm", "order"]);
const uOther = await user("other-owner@example.test", "王老闆");
await member(C, uOther, "owner");

console.log(JSON.stringify({ today: TODAY, beauty: "demo-beauty", solo: "demo-solo", other: "demo-other", links: L, soloLink: link2.code }, null, 2));
