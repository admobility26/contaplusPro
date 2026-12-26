import { describe, expect, test } from "bun:test";
import { applyAISuggestion } from "../src/lib/local-ai";
import type { DraftEntry } from "../src/lib/household";
import { defaultCategories } from "../src/lib/defaults";

const exp = defaultCategories.find(c=>c.type==="expense")!;
const inc = defaultCategories.find(c=>c.type==="income")!;
const draft: DraftEntry = {description:"compra",amount:19.95,type:"",accountId:"account",transferAccountId:"",categoryId:"",date:"2026-12-23",installmentCount:1,plan:false,warning:""};
describe("clasificador IA local",()=>{
  test("propone categoría y tipo, conserva datos económicos",()=>{
    const result = applyAISuggestion(draft,{type:"expense", categoryId:exp.id},defaultCategories);
    expect(result).toMatchObject({...draft,type:"expense",categoryId:exp.id,warning:"La IA propone el tipo; compruébalo"});
  });
  test("no cambia tipo explícito ni usa categoría de otro tipo",()=>{
    const existing = {...draft,type:"expense" as const,categoryId:exp.id};
    expect(applyAISuggestion(existing,{type:"income",categoryId:inc.id},defaultCategories)).toEqual(existing);
  });
  test("no inventa categorías",()=>{
    expect(applyAISuggestion(draft,{type:"expense",categoryId:"inventado"},defaultCategories).categoryId).toBe("");
  });
  test("no modifica una previsión a ingreso",()=>{
    const planned={...draft,plan:true};
    expect(applyAISuggestion(planned,{type:"income",categoryId:inc.id},defaultCategories)).toEqual(planned);
  });
});
