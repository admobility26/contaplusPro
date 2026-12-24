use contaplus_core::{validation::validate_data,vault::Vault};
use serde_json::{json,Value};
use tempfile::tempdir;
const PASSWORD:&str="contraseña de prueba 123";
fn fixture()->Value{ json!({
 "version":1,"exportedAt":"2026-01-01T00:00:00Z",
 "accounts":[{"id":"a","name":"Gastos de ejemplo","type":"checking","openingBalance":100.0,"active":true},
 {"id":"b","name":"Nómina","type":"checking","openingBalance":200.0,"active":true}],
 "categories":[{"id":"food","name":"Comida","type":"expense"},{"id":"salary","name":"Salario","type":"income"},
 {"id":"transfer","name":"Transferencia","type":"transfer"}],
 "transactions":[{"id":"t","date":"2026-01-01","description":"Movimiento secreto de prueba","amount":-20.50,"type":"expense","categoryId":"food","accountId":"a"}],
 "settings":{"monthlySavingsTarget":300,"household":{"income":2000,"categories":{"food":400},"planned":[]}}
}) }
#[test] fn valid_snapshot(){assert!(validate_data(&fixture()).is_ok());}
#[test] fn incorrect_sign(){let mut d=fixture();d["transactions"][0]["amount"]=json!(20.50);assert!(validate_data(&d).is_err());}
#[test] fn unknown_account(){let mut d=fixture();d["transactions"][0]["accountId"]=json!("c");assert!(validate_data(&d).is_err());}
#[test] fn bad_date(){let mut d=fixture();d["transactions"][0]["date"]=json!("2026-02-31");assert!(validate_data(&d).is_err());}
#[test] fn fractional_cent(){let mut d=fixture();d["transactions"][0]["amount"]=json!(-20.505);assert!(validate_data(&d).is_err());}
#[test] fn linked_transfers(){
 let mut d=fixture();let t=d["transactions"].as_array_mut().unwrap();
 t.push(json!({"id":"p1","date":"2026-01-01","description":"Transferir","amount":-25,"type":"transfer","categoryId":"transfer","accountId":"a","transferAccountId":"b","transferPairId":"p2"}));
 t.push(json!({"id":"p2","date":"2026-01-01","description":"Transferir","amount":25,"type":"transfer","categoryId":"transfer","accountId":"b","transferAccountId":"a","transferPairId":"p1"}));
 assert!(validate_data(&d).is_ok());d["transactions"][2]["amount"]=json!(20);assert!(validate_data(&d).is_err());
}
#[test] fn native_encrypted_round_trip_and_revision(){
 let temp=tempdir().unwrap();let path=temp.path().join("vault.sqlite");
 let mut v=Vault::open(&path).unwrap();assert!(!v.exists().unwrap());
 let opened=v.create(PASSWORD.into(),fixture()).unwrap();assert_eq!(opened.revision,1);assert!(v.exists().unwrap());
 let backup=v.export(&opened.token).unwrap();assert!(!backup.contains("Movimiento secreto"));
 let bytes=std::fs::read(&path).unwrap();assert!(!bytes.windows(b"Movimiento secreto".len()).any(|x|x==b"Movimiento secreto"));
 let mut data=fixture();data["transactions"][0]["amount"]=json!(-30);
 assert_eq!(v.write(&opened.token,1,data.clone()).unwrap(),2);
 assert!(v.write(&opened.token,1,fixture()).is_err());
 v.lock(&opened.token);assert!(v.export(&opened.token).is_err());drop(v);
 let mut v=Vault::open(&path).unwrap();assert!(v.unlock("contraseña equivocada".into()).is_err());
 let opened=v.unlock(PASSWORD.into()).unwrap();assert_eq!(opened.data,data);assert_eq!(opened.revision,2);
 assert!(v.restore(&opened.token,2,backup.clone(),"no es la contraseña".into()).is_err());
 assert_eq!(v.export(&opened.token).unwrap().contains("Movimiento secreto"),false);
 let restored=v.restore(&opened.token,2,backup,PASSWORD.into()).unwrap();assert_eq!(restored.data,fixture());assert_eq!(restored.revision,3);assert!(v.export(&opened.token).is_err());
}
#[test] fn malformed_snapshot_preserves_data(){
 let temp=tempdir().unwrap();let mut v=Vault::open(&temp.path().join("vault.sqlite")).unwrap();let opened=v.create(PASSWORD.into(),fixture()).unwrap();
 let mut d=fixture();d["transactions"][0]["accountId"]=json!("no-existe");
 assert!(v.write(&opened.token,1,d).is_err());v.lock_all();
 assert_eq!(v.unlock(PASSWORD.into()).unwrap().data,fixture());
}
