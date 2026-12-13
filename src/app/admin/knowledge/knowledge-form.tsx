import { Input, Select } from "@/components/ui/field";
import { ActionForm, L, Textarea } from "@/components/ui/action-form";
import { addKnowledge, saveKnowledge } from "./actions";
import { KIND_LABEL, ORIGIN_LABEL, VERIFY_LABEL } from "./labels";
import type { KindOptions } from "@/lib/knowledge/kinds";
import { KNOWLEDGE_CATEGORIES } from "@/lib/knowledge/categories";

/** 新增或修改知識的表單（同一張） */
export function KnowledgeForm({ k, companies = [], categories = [], kinds }: {
  k?: { id: string; title: string; content: string; applies_when: string; rationale: string; outcome: string; tags: string[]; origin: string; verification: string; owner_only: boolean; company: string; category: string;
    kind: string; business_key: string | null; industry_key: string | null; ai_usable: boolean };
  companies?: string[]; categories?: string[]; kinds: KindOptions;
}) {
  const listId = k ? `kn-${k.id}` : "kn-new";
  const cats = [...new Set([...KNOWLEDGE_CATEGORIES, ...categories])];
  return (
    <ActionForm action={k ? saveKnowledge : addKnowledge} hidden={k ? { id: k.id } : {}} submit={k ? "儲存修改" : "新增"} kind="primary" resetOnSuccess={!k}>
      <fieldset className="m-0 p-0 border-0 grid gap-3 md:grid-cols-3">
        <legend className="text-[13px] font-semibold mb-2">知識類型（決定之後哪些 AI 可以用）</legend>
        <L label="類型" hint="自有企業：只給我們自己的事業用。通用商業、產業：之後會給開通 AI 的商家使用（商家看不到原文）" className="md:col-span-3">
          <Select name="kind" defaultValue={k?.kind ?? "own_business"}>{Object.entries(KIND_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select>
        </L>
        <L label="所屬事業" hint="類型是「自有企業」時填">
          <Select name="business" defaultValue={k?.business_key ?? kinds.businesses[0]?.key}>{kinds.businesses.map((b) => <option key={b.key} value={b.key}>{b.name}</option>)}</Select>
        </L>
        <L label="產業" hint="類型是「產業」時填">
          <Select name="industry" defaultValue={k?.industry_key ?? ""}><option value="">（不適用）</option>{kinds.industries.map((i) => <option key={i.key} value={i.key}>{i.name}</option>)}</Select>
        </L>
        <label className="flex items-center gap-2 text-[14px] md:pt-6"><input type="checkbox" name="aiUsable" defaultChecked={k?.ai_usable} className="size-4" />可給 AI 使用</label>
        <label className="flex items-start gap-2 text-[13px] text-muted-foreground md:col-span-3">
          <input type="checkbox" name="shareOk" className="size-4 mt-0.5" />
          改成「通用商業」或「產業」時要勾：我確認這條不含我們自己的機密，可以給其他商家的 AI 使用
        </label>
      </fieldset>
      <div className="grid gap-3 md:grid-cols-2">
        <L label="相關企業或客戶" hint="這條知識是關於誰，例：均祐企業、玩具店"><Input name="company" maxLength={80} defaultValue={k?.company} list={`${listId}-co`} placeholder="均祐企業" /></L>
        <L label="分類" hint="選一個或自己打"><Input name="category" maxLength={40} defaultValue={k?.category} list={`${listId}-cat`} placeholder="定價" /></L>
        <datalist id={`${listId}-co`}>{companies.map((c) => <option key={c} value={c} />)}</datalist>
        <datalist id={`${listId}-cat`}>{cats.map((c) => <option key={c} value={c} />)}</datalist>
        <L label="標題" className="md:col-span-2"><Input name="title" required maxLength={200} defaultValue={k?.title} placeholder="例：報價一律報未稅價" /></L>
        <L label="內容" className="md:col-span-2"><Textarea name="content" required maxLength={8000} rows={6} defaultValue={k?.content} /></L>
        <L label="什麼時候用" hint="例：客人問價格時"><Input name="appliesWhen" maxLength={1000} defaultValue={k?.applies_when} /></L>
        <L label="標籤" hint="用逗號或頓號分開"><Input name="tags" maxLength={1000} defaultValue={k?.tags.join("、")} placeholder="定價、話術" /></L>
        <L label="為什麼這樣決定" className="md:col-span-2"><Textarea name="rationale" maxLength={2000} rows={2} defaultValue={k?.rationale} /></L>
        <L label="後來結果" hint="不知道就空白" className="md:col-span-2"><Textarea name="outcome" maxLength={2000} rows={2} defaultValue={k?.outcome} /></L>
        <L label="來源"><Select name="origin" defaultValue={k?.origin ?? "user_decision"}>{Object.entries(ORIGIN_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></L>
        <L label="驗證程度"><Select name="verification" defaultValue={k?.verification ?? "unverified"}>{Object.entries(VERIFY_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></L>
        <label className="flex items-center gap-2 text-[14px]"><input type="checkbox" name="ownerOnly" defaultChecked={k?.owner_only} className="size-4" />機密（只有平台負責人看得到）</label>
        {k ? <L label="為什麼改（會記在歷史版本）"><Input name="reason" maxLength={300} /></L>
          : <label className="flex items-center gap-2 text-[14px]"><input type="checkbox" name="active" className="size-4" />直接生效（不勾＝先放待確認）</label>}
      </div>
    </ActionForm>
  );
}
