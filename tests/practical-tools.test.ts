import {describe,expect,test} from "bun:test";
import {parseBatch,receiptDraft,spendingOverview,simulatePurchase} from "../src/lib/assistant-practical";
import {learnedCategory} from "../src/lib/classification";
import {parseBankTextDetailed} from "../src/lib/bank-parser";
import {projectBudget,parseEntry} from "../src/lib/household";
import {createTransactionRecord,reverseTransactionRecord,bulkCategoryChange} from "../src/lib/transaction-history";
import {defaultAccounts,defaultCategories,defaultSettings} from "../src/lib/defaults";
import {applyTransactionEntry} from "../src/lib/transaction-entry";
import type {Account,AppSettings,Transaction} from "../src/types";
const a={...defaultAccounts[0]!,id:"a",name:"Principal",openingBalance:1000};
const visa:Account={...a,id:"v",name:"VISA",type:"credit",openingBalance:0,outstandingBalance:70};
const savings:Account={...a,id:"s",name:"Ahorro",type:"savings",openingBalance:500};
const accounts=[a,visa,savings],cats=defaultCategories;
const row:Transaction={id:"x",date:"2026-12-10",description:"Eroski",type:"expense",amount:-100,categoryId:"exp-food",accountId:"a",source:"manual",reviewed:true,excluded:false,createdAt:"original",updatedAt:"original"};
const today="2026-12-23";
const food=cats.find(c=>c.id==="exp-food") || cats.find(c=>c.name==="Alimentación")!;
const optional=cats.find(c=>c.id==="exp-other")!;
const settings:AppSettings={...defaultSettings,monthlySavingsTarget:100,household:{income:1500,confirmedComplete:true,categories:{[food.id]:200},planned:[{id:"plan",description:"Seguro",categoryId:food.id,accountId:"a",amount:50,firstDate:"2026-12-25",intervalMonths:1,count:3}]}};
const r={...row,categoryId:food.id};
describe("Asistente práctico",()=>{
  test("comprende dos gastos en una frase y una cuenta explícitamente compartida",()=>{
    const result=parseBatch("He gastado 85 € en Eroski y 40 € en gasolina, los dos con la VISA",accounts,cats,[],today);
    expect(result.length).toBe(2); expect(result.map(x=>x.draft.amount)).toEqual([85,40]);
    expect(result.every(x=>x.draft.type==="expense"&&x.draft.accountId==="v")).toBe(true);
    expect(result[0]!.draft.description).toBe("Eroski"); expect(result[1]!.draft.description).toBe("gasolina");
  });
  test("no reparte un importe ambiguo ni inventa cuenta común",()=>{
    expect(parseBatch("Pago 50 € de los 100 € de la factura",accounts,cats,[],today)).toEqual([]);
    const result=parseBatch("He pagado 10 € con Principal; cobrado 20 €",accounts,cats,[],today);
    expect(result[0]!.draft.accountId).toBe("a");expect(result[1]!.draft.accountId).toBe("");
  });
  test("reconoce seis cuotas sin contabilizar como gasto real",()=>{
    const d=parseEntry("Compra de 300 € en seis cuotas",accounts,cats,[],today);
    expect(d.plan).toBe(true);expect(d.installmentCount).toBe(6);expect(d.amount).toBe(300);
  });
  test("total y fecha de ticket, evita usar subtotal o IVA",()=>{
    const d=receiptDraft("EROSKI\n21/12/2026\nSUBTOTAL 11,00\nIVA 1,10\nTOTAL 12,10\nENTREGADO 20,00",accounts,cats,[]);
    expect(d.description).toBe("EROSKI");expect(d.amount).toBe(12.1);expect(d.date).toBe("2026-12-21");expect(d.accountId).toBe("");
    expect(receiptDraft("EROSKI\nTOTAL 12,10\nTOTAL 15,00",accounts,cats,[]).amount).toBeNull();
    expect(receiptDraft("EROSKI\nSUBTOTAL 12,10\nIVA 1,20",accounts,cats,[]).amount).toBeNull();
  });
  test("aprende la categoría corregida del concepto original de extracto",()=>{
    const imported={...r,source:"pdf" as const,description:"COMPRA EROSKI",categoryId:food.id};
    const updated=applyTransactionEntry([imported],{...imported,description:"Supermercado",categoryId:optional.id,categoryConfirmed:true},accounts,cats);
    expect(learnedCategory("COMPRA EROSKI","expense",cats,updated)?.id).toBe(optional.id);
    const bank=parseBankTextDetailed("21/12/2026 COMPRA EROSKI -12,00","a",cats,updated).candidates[0]!;
    expect(bank.categoryId).toBe(optional.id);expect(bank.learned).toBe(true);
  });
  test("calcula efectivo libre descontando reserva, tarjeta y gastos pendientes; no suma ahorro ni ingresos futuros",()=>{
    const result=spendingOverview(accounts,[r],cats,settings,today);
    expect(result.remaining).toBe(150);expect(result.cash).toBe(900);expect(result.savings).toBe(500);
    expect(result.cardReserve).toBe(70);expect(result.available).toBe(580);
    expect(spendingOverview(accounts,[],cats,defaultSettings,today).available).toBeNull();
  });
  test("calendario concilia pagos parciales sin doble contabilización",()=>{
    const p={...r,id:"bill",description:"Seguro",amount:-20,date:"2026-12-22"};
    const report=projectBudget([r,p],cats,settings,"2026-12",today);
    expect(report.forecast[0]!.payments[0]!.remaining).toBe(30);
    expect(report.forecast[0]!.pendingScheduled).toBe(30);
    expect(report.forecast[0]!.pendingBase).toBe(100);
    expect(report.forecast[1]!.payments[0]!.date).toBe("2027-01-25");
    expect(report.forecast[1]!.pendingScheduled).toBe(50);
  });
  test("simula cuotas exactas, inicio posterior y ahorro",()=>{
    const report=projectBudget([r],cats,settings,"2026-12",today);
    const sim=simulatePurchase(report,100,3,"2027-01",100)!;
    expect(sim.quota).toBe(33.33);expect(sim.last).toBe(33.34);
    expect(sim.rows.slice(0,4).map(p=>p.quota)).toEqual([0,33.33,33.33,33.34]);
    expect(sim.rows[1]!.after).toBeCloseTo(report.forecast[1]!.margin-133.33,2);
    expect(simulatePurchase(report,100,0,"2027-01",100)).toBeNull();
  });
  test("edición masiva aprende y deshacer restaura solo cambios",()=>{
    const second={...r,id:"two",description:"Café"};
    const after=bulkCategoryChange([r,second],["x","two"],optional,"now");
    const journal=createTransactionRecord([r,second],after,"Categoría","record","now")!;
    expect(journal.changes.length).toBe(2);expect(after.every(t=>t.categoryConfirmed)).toBe(true);
    expect(reverseTransactionRecord(after,journal,accounts,cats)).toEqual([r,second]);
    expect(()=>reverseTransactionRecord([{...after[0]!,amount:-101},after[1]!],journal,accounts,cats)).toThrow();
  });
});
