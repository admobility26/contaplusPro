use crate::{validation::validate_data, Result};
use aes_gcm::{aead::{Aead, KeyInit}, Aes256Gcm, Nonce};
use base64::{engine::general_purpose::STANDARD, Engine};
use pbkdf2::pbkdf2_hmac;
use rand::{rngs::OsRng, RngCore};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::Sha256;
use std::{fs, path::Path, time::Duration};
use zeroize::Zeroizing;

const ITERATIONS:u32=600_000;
const MAX_DATA:usize=64*1024*1024;
const MAX_ENVELOPE:usize=MAX_DATA*2;
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope {
    format:String, version:u32, algorithm:String, kdf:String, iterations:u32,
    salt:String, iv:String, ciphertext:String,
}
impl Envelope {
    fn parse(raw:&str)->Result<Self>{
        if raw.len()>MAX_ENVELOPE {return Err("La copia cifrada es demasiado grande.".into());}
        let env:Self=serde_json::from_str(raw).map_err(|_|"Formato de copia cifrada no válido.")?;
        if env.format!="finanzas-local-encrypted"||env.version!=1||env.algorithm!="AES-256-GCM"||
            env.kdf!="PBKDF2-SHA256"||env.iterations!=ITERATIONS||
            STANDARD.decode(&env.salt).map_or(true,|v| v.len()!=16)||
            STANDARD.decode(&env.iv).map_or(true,|v| v.len()!=12) {
            return Err("Metadatos de cifrado no compatibles.".into());
        }
        Ok(env)
    }
}
#[derive(Serialize, Debug)]
#[serde(rename_all="camelCase")]
pub struct Opened { pub token:String, pub revision:u64, pub data:Value }
struct Session { token:String, revision:u64, key:Zeroizing<[u8;32]>, salt:String }
pub struct Vault { conn:Connection, session:Option<Session> }
fn db_error(_:rusqlite::Error)->String { "No se pudo acceder a la caja SQLite local.".into() }
fn random<const N:usize>()->[u8;N] { let mut buf=[0;N];OsRng.fill_bytes(&mut buf);buf }
fn derive(password:&str,salt:&str)->Result<Zeroizing<[u8;32]>> {
    let salt=STANDARD.decode(salt).map_err(|_|"Sal no válida.")?;
    if salt.len()!=16||password.len()>4096 {return Err("Contraseña o sal no válida.".into());}
    let mut key=Zeroizing::new([0u8;32]);
    pbkdf2_hmac::<Sha256>(password.as_bytes(),&salt,ITERATIONS,key.as_mut());
    Ok(key)
}
fn seal(data:&Value,key:&[u8;32],salt:&str)->Result<String> {
    validate_data(data)?;
    let bytes=Zeroizing::new(serde_json::to_vec(data).map_err(|_|"Datos no válidos.")?);
    if bytes.len()>MAX_DATA {return Err("La caja supera el límite local de 64 MB de datos.".into());}
    let iv=random::<12>();
    let cipher=Aes256Gcm::new_from_slice(key).map_err(|_|"Clave no válida.")?;
    let encrypted=cipher.encrypt(Nonce::from_slice(&iv),bytes.as_slice()).map_err(|_|"No se pudo cifrar.")?;
    serde_json::to_string(&Envelope {format:"finanzas-local-encrypted".into(),version:1,algorithm:"AES-256-GCM".into(),kdf:"PBKDF2-SHA256".into(),iterations:ITERATIONS,salt:salt.into(),iv:STANDARD.encode(iv),ciphertext:STANDARD.encode(encrypted)}).map_err(|_|"No se pudo construir la copia cifrada.".into())
}
fn unseal(env:&Envelope,password:&str)->Result<(Zeroizing<[u8;32]>,Value)> {
    let key=derive(password,&env.salt)?;
    let iv=STANDARD.decode(&env.iv).map_err(|_|"IV no válido.")?;
    let encrypted=STANDARD.decode(&env.ciphertext).map_err(|_|"Copia dañada.")?;
    if encrypted.len()>MAX_DATA+16 {return Err("La caja supera el límite de datos.".into());}
    let cipher=Aes256Gcm::new_from_slice(key.as_ref()).map_err(|_|"Clave inválida.")?;
    let bytes=Zeroizing::new(cipher.decrypt(Nonce::from_slice(&iv),encrypted.as_slice()).map_err(|_|"Contraseña incorrecta o datos cifrados dañados.")?);
    let data:Value=serde_json::from_slice(bytes.as_slice()).map_err(|_|"El contenido descifrado no es compatible.")?;
    validate_data(&data)?;
    Ok((key,data))
}
impl Vault {
    /// SQLite holds only authenticated ciphertext and metadata, not individual plaintext bank rows.
    pub fn open(path:&Path)->Result<Self> {
        let parent=path.parent().ok_or("Directorio de datos no válido.")?;
        fs::create_dir_all(parent).map_err(|_|"No se pudo crear el directorio privado.")?;
        #[cfg(unix)] {
            use std::os::unix::fs::{OpenOptionsExt,PermissionsExt};
            fs::set_permissions(parent,fs::Permissions::from_mode(0o700)).map_err(|_|"No se pudo proteger el directorio privado.")?;
            if fs::symlink_metadata(path).is_ok_and(|m|m.file_type().is_symlink()) {return Err("No se admite un enlace simbólico para la caja.".into());}
            let _=fs::OpenOptions::new().create(true).append(true).mode(0o600).open(path).map_err(|_|"No se pudo abrir la caja privada.")?;
            fs::set_permissions(path,fs::Permissions::from_mode(0o600)).map_err(|_|"No se pudo proteger la caja.")?;
        }
        let conn=Connection::open(path).map_err(db_error)?;
        conn.busy_timeout(Duration::from_secs(5)).map_err(db_error)?;
        conn.execute_batch("PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON; CREATE TABLE IF NOT EXISTS vault (id INTEGER PRIMARY KEY CHECK(id=1), envelope TEXT NOT NULL, revision INTEGER NOT NULL);").map_err(db_error)?;
        Ok(Self{conn,session:None})
    }
    fn stored(&self)->Result<Option<(String,u64)>> {
        self.conn.query_row("SELECT envelope,revision FROM vault WHERE id=1",[],|row|Ok((row.get(0)?,row.get(1)?))).optional().map_err(db_error)
    }
    pub fn exists(&self)->Result<bool>{Ok(self.stored()?.is_some())}
    fn opened(&mut self,key:Zeroizing<[u8;32]>,salt:String,revision:u64,data:Value)->Opened {
        let token=STANDARD.encode(random::<24>());
        self.session=Some(Session{token:token.clone(),revision,key,salt});
        Opened{token,revision,data}
    }
    pub fn create(&mut self,password:String,data:Value)->Result<Opened> {
        let password=Zeroizing::new(password);
        if password.chars().count()<12 {return Err("Utiliza al menos 12 caracteres para la contraseña.".into());}
        if self.exists()? {return Err("Ya existe una caja cifrada.".into());}
        let salt=STANDARD.encode(random::<16>());
        let key=derive(&password,&salt)?;
        let env=seal(&data,&key,&salt)?;
        self.conn.execute("INSERT INTO vault(id,envelope,revision) VALUES(1,?1,1)",params![env]).map_err(db_error)?;
        Ok(self.opened(key,salt,1,data))
    }
    pub fn unlock(&mut self,password:String)->Result<Opened> {
        let password=Zeroizing::new(password);
        self.session=None;
        let (raw,rev)=self.stored()?.ok_or("No existe la caja cifrada.")?;
        let env=Envelope::parse(&raw)?;
        let (key,data)=unseal(&env,&password)?;
        Ok(self.opened(key,env.salt,rev,data))
    }
    fn authorized(&self,token:&str)->Result<&Session>{
        self.session.as_ref().filter(|s|s.token==token).ok_or_else(||"La caja está bloqueada o cambió la sesión.".into())
    }
    pub fn lock(&mut self,token:&str) {
        if self.session.as_ref().is_some_and(|s|s.token==token) {self.session=None;}
    }
    pub fn lock_all(&mut self){ self.session=None; }
    pub fn write(&mut self,token:&str,revision:u64,data:Value)->Result<u64> {
        let s=self.authorized(token)?;
        if s.revision!=revision {return Err("Los datos han cambiado. Vuelve a abrir la caja.".into());}
        let new_rev=revision.checked_add(1).ok_or("Revisión no válida.")?;
        let env=seal(&data,&s.key,&s.salt)?;
        // One compare-and-swap SQL commit. No incomplete batches or stale writers.
        if self.conn.execute("UPDATE vault SET envelope=?1,revision=?2 WHERE id=1 AND revision=?3",params![env,new_rev,revision]).map_err(db_error)?!=1 {
            self.session=None;return Err("Otra sesión modificó la caja. Vuelve a abrirla.".into());
        }
        if let Some(s)=self.session.as_mut(){s.revision=new_rev;}
        Ok(new_rev)
    }
    pub fn export(&self,token:&str)->Result<String>{
        let s=self.authorized(token)?;
        let (raw,revision)=self.stored()?.ok_or("No existe la caja.")?;
        if revision!=s.revision {return Err("La caja cambió; vuelve a abrirla.".into());}
        Envelope::parse(&raw)?;
        Ok(raw)
    }
    pub fn restore(&mut self,token:&str,revision:u64,raw:String,password:String)->Result<Opened>{
        let old=self.authorized(token)?;
        if old.revision!=revision{return Err("La caja cambió. Vuelve a abrirla.".into());}
        let password=Zeroizing::new(password);
        let env=Envelope::parse(&raw)?;
        let (key,data)=unseal(&env,&password)?;
        let next=revision.checked_add(1).ok_or("Revisión no válida.")?;
        // Never replace a valid vault with an unreadable or unauthenticated backup.
        if self.conn.execute("UPDATE vault SET envelope=?1,revision=?2 WHERE id=1 AND revision=?3",params![raw,next,revision]).map_err(db_error)?!=1 {return Err("La caja cambió durante la restauración.".into());}
        Ok(self.opened(key,env.salt,next,data))
    }
}
