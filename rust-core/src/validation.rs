use crate::Result;
use chrono::NaiveDate;
use serde_json::Value;
use std::collections::{HashMap, HashSet};

const MAX_ROWS: usize = 200_000;
pub fn is_euro(value: &Value, nonnegative: bool, nonzero: bool) -> bool {
    value.as_f64().is_some_and(|n| n.is_finite() && n.abs() <= 1_000_000_000_000.0
       && (!nonnegative || n >= 0.0) && (!nonzero || n != 0.0)
       && (n * 100.0 - (n * 100.0).round()).abs() < 0.02)
}
fn text<'a>(v: &'a Value, field: &str) -> Result<&'a str> {
    v.get(field).and_then(Value::as_str).filter(|x| !x.trim().is_empty() && x.len() <= 4096)
        .ok_or_else(|| format!("Campo contable no válido: {field}."))
}
fn date(v: &Value) -> bool {
    v.as_str().is_some_and(|s| s.len() == 10 && NaiveDate::parse_from_str(s, "%Y-%m-%d").is_ok())
}
fn rows<'a>(v: &'a Value, field: &str, max: usize) -> Result<&'a Vec<Value>> {
    v.get(field).and_then(Value::as_array).filter(|x| x.len() <= max)
        .ok_or_else(|| format!("Colección contable no válida: {field}."))
}
fn optional_money(v: &Value, field: &str, nonnegative: bool) -> Result<()> {
    if let Some(n) = v.get(field) { if !n.is_null() && !is_euro(n, nonnegative, false) {
        return Err(format!("Importe no válido: {field}."));
    } }
    Ok(())
}
/// Independently validates the accounting snapshot before Rust stores it.
/// The established deterministic forecasting and editing rules stay in TypeScript.
pub fn validate_data(v: &Value) -> Result<()> {
    if v.get("version").and_then(Value::as_u64) != Some(1) { return Err("Versión de datos no compatible.".into()); }
    let accounts = rows(v, "accounts", 10_000)?;
    let categories = rows(v, "categories", 10_000)?;
    let transactions = rows(v, "transactions", MAX_ROWS)?;
    let settings = v.get("settings").filter(|x| x.is_object()).ok_or("Ajustes no válidos.")?;
    let mut acc = HashSet::new();
    for a in accounts {
        let id = text(a, "id")?;
        text(a, "name")?;
        let kind = text(a, "type")?;
        if !acc.insert(id) || !["checking","savings","credit","mortgage","loan","cash","paypal"].contains(&kind)
           || !is_euro(&a["openingBalance"], false, false) || !a["active"].is_boolean() {
            return Err("Cuenta duplicada, tipo o saldo inicial no válido.".into());
        }
        for f in ["creditLimit","monthlyPayment","outstandingBalance"] { optional_money(a,f,false)?; }
        optional_money(a,"reconciledBalance",false)?;
        if let Some(d) = a.get("reconciledDate") {
            if !d.is_null() && !date(d) { return Err("Fecha de conciliación no válida.".into()); }
        }
        if let Some(day) = a.get("billingDay") {
            if !day.is_null() && !day.as_u64().is_some_and(|n| (1..=31).contains(&n)) {return Err("Día de liquidación no válido.".into());}
        }
    }
    for a in accounts {
        if let Some(id) = a.get("linkedAccountId").and_then(Value::as_str).filter(|s|!s.is_empty()) {
            if !acc.contains(id) || id == text(a,"id")? { return Err("Cuenta vinculada no válida.".into()); }
        }
    }
    let mut cats = HashMap::new();
    for c in categories {
        let id = text(c,"id")?;
        text(c,"name")?;
        let kind = text(c,"type")?;
        if !["expense","income","transfer"].contains(&kind) || cats.insert(id,kind).is_some() {
            return Err("Categoría duplicada o de tipo no válido.".into());
        }
    }
    let mut txs = HashMap::new();
    for t in transactions {
        let id = text(t,"id")?;
        let account = text(t,"accountId")?;
        let category = text(t,"categoryId")?;
        let kind = text(t,"type")?;
        text(t,"description")?;
        if !acc.contains(account) || cats.get(category) != Some(&kind) || !date(&t["date"]) ||
            !is_euro(&t["amount"], false, true) || txs.insert(id,t).is_some() {
            return Err("Movimiento duplicado, fecha, cuenta, categoría o importe no válido.".into());
        }
        let amount=t["amount"].as_f64().unwrap_or_default();
        if (kind=="income" && amount<0.0) || (kind=="expense" && amount>0.0) {return Err("Signo contable incoherente.".into());}
        if let Some(dest)=t.get("transferAccountId").and_then(Value::as_str).filter(|s|!s.is_empty()) {
            if kind!="transfer" || dest==account || !acc.contains(dest) {return Err("Transferencia a cuenta no válida.".into());}
        }
    }
    for (id,t) in &txs {
        if let Some(pair)=t.get("transferPairId").and_then(Value::as_str).filter(|s|!s.is_empty()) {
            let other=txs.get(pair).ok_or("Falta el segundo apunte de una transferencia.")?;
            if *id==pair || t["type"]!="transfer" || other["type"]!="transfer" ||
               other["transferPairId"].as_str()!=Some(*id) || t["accountId"]!=other["transferAccountId"] ||
               t["transferAccountId"]!=other["accountId"] || t["date"]!=other["date"] ||
               ((t["amount"].as_f64().unwrap_or_default()+other["amount"].as_f64().unwrap_or_default())*100.0).abs()>0.01 {
                return Err("Transferencia vinculada incoherente.".into());
            }
        }
    }
    optional_money(settings,"monthlySavingsTarget",true)?;
    if let Some(h)=settings.get("household").filter(|h|!h.is_null()) {
        if !h.is_object(){return Err("Presupuesto no válido.".into());}
        optional_money(h,"income",true)?;
        if let Some(c)=h.get("categories") {
            let m=c.as_object().ok_or("Límites de presupuesto no válidos.")?;
            for (id,number) in m { if cats.get(id.as_str())!=Some(&"expense")||!is_euro(number,true,false){return Err("Presupuesto de categoría no válido.".into());} }
        }
        if let Some(p)=h.get("planned") {
            let p=p.as_array().ok_or("Previsiones no válidas.")?;
            let mut ids=HashSet::new();
            for plan in p {
                if !ids.insert(text(plan,"id")?)|| !acc.contains(text(plan,"accountId")?) ||
                   cats.get(text(plan,"categoryId")?)!=Some(&"expense") || !date(&plan["firstDate"]) ||
                   !is_euro(&plan["amount"],true,true) ||
                   !plan["intervalMonths"].as_u64().is_some_and(|n|(1..=12).contains(&n)) ||
                   !(plan["count"].is_null() || plan["count"].as_u64().is_some_and(|n|(1..=120).contains(&n))) {
                    return Err("Previsión duplicada o no válida.".into());
                }
                optional_money(plan,"finalAmount",true)?;
            }
        }
    }
    Ok(())
}
