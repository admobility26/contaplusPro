import {describe,expect,test} from "bun:test";
import {applyTransactionEntry,editSource} from "../src/lib/transaction-entry";
import {parseEntry,balanceAt} from "../src/lib/household";
import {defaultCategories,defaultAccounts} from "../src/lib/defaults";
import type {Account,Transaction} from "../src/types";
const a={...defaultAccounts[0]!,id:"a",name:"Principal",openingBalance:1000};
const b={...a,id:"b",name:"Ahorro",openingBalance:100};
const c={...a,id:"c",name:"Antigua",active:false};
const card:Account={...a,id:"visa",name:"Visa",type:"credit"};
const accounts=[a,b,c,card],cats=defaultCategories;
const row:Transaction={id:"one",date:"2026-12-01",description:"Panadería",type:"expense",amount:-30,categoryId:"exp-other",accountId:"a",source:"pdf",sourceFile:"banco.pdf",reviewed:false,excluded:false,createdAt:"original",updatedAt:"original",merchant:"Panadería"};
const save=(rows:Transaction[],t:Transaction)=>applyTransactionEntry(rows,t,accounts,cats,()=>"pair","now");
describe("Edición manual",()=>{
  test("corrige cualquier fila importada sin perder procedencia; recalcula saldo",()=>{
    const result=save([row],{...row,description:"Alimentación",amount:25,accountId:"c",date:"2026-12-02",reviewed:true});
    expect(result.length).toBe(1);
    expect(result[0]).toMatchObject({id:row.id,amount:-25,accountId:"c",source:"pdf",sourceFile:"banco.pdf",createdAt:"original",reviewed:true,updatedAt:"now"});
    expect(result[0]!.merchant).toBeUndefined();
    expect(balanceAt(a,result,"2026-12-23")).toBe(1000);
    expect(balanceAt(c,result,"2026-12-23")).toBe(975);
  });
  test("corrige signos, fecha, cuenta y categoría, valida datos",()=>{
    const next=save([row],{...row,type:"income",categoryId:"inc-other",amount:-50})[0]!;
    expect(next.amount).toBe(50);
    for(const invalid of [{amount:0},{amount:NaN},{date:"2026-02-31"},{accountId:"missing"},{categoryId:"inc-other"}])
      expect(()=>save([row],{...row,...invalid})).toThrow();
  });
  test("preserva apuntes duplicados existentes, pero bloquea un nuevo duplicado",()=>{
    const copy={...row,id:"two"};
    expect(save([row,copy],{...row,notes:"confirmado"}).length).toBe(2);
    expect(()=>save([row],copy)).toThrow();
  });
  test("edita transferencia desde cualquier lado sin invertir signo ni duplicar",()=>{
    const tr={...row,type:"transfer" as const,categoryId:"transfer",transferAccountId:"b"};
    const paired=save([],tr);
    expect(paired.map(t=>t.amount)).toEqual([-30,30]);
    expect(editSource(paired[1]!,paired).id).toBe("one");
    const updated=save(paired,{...paired[1]!,amount:55});
    expect(updated.find(t=>t.accountId==="a")!.amount).toBe(-55);
    expect(updated.find(t=>t.accountId==="b")!.amount).toBe(55);
    const changed=save(updated,{...editSource(updated[0]!,updated),type:"expense",categoryId:"exp-other"});
    expect(changed.length).toBe(1);
    expect(changed[0]!.transferPairId).toBeUndefined();
    expect(changed[0]!.transferAccountId).toBeUndefined();
  });
  test("respeta una liquidación VISA importada sin inventar asiento en destino",()=>{
    const t={...row,type:"transfer" as const,categoryId:"exp-card",cardAccountId:"visa",statementMonth:"2026-11"};
    const result=save([t],{...t,notes:"revisado"});
    expect(result.length).toBe(1);
    expect(result[0]).toMatchObject({cardAccountId:"visa",statementMonth:"2026-11",amount:-30});
  });
  test("valida cuotas, elimina metadatos de tarjeta al cambiar de cuenta",()=>{
    const t={...row,accountId:"visa",installmentEnabled:true,installmentNumber:2,installmentCount:6,installmentPrincipal:25,installmentInterest:5};
    expect(save([t],t)[0]!.installmentEnabled).toBe(true);
    expect(()=>save([t],{...t,installmentNumber:7})).toThrow();
    expect(save([t],{...t,accountId:"a"})[0]!.installmentEnabled).toBeUndefined();
  });
  test("conserva palabras con tildes al interpretar concepto",()=>{
    expect(parseEntry("Panadería 3,50 € con Principal",accounts,cats,[]).description).toBe("Panadería");
  });
});
