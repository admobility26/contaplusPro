import { invoke, isTauri } from "@tauri-apps/api/core";
import type { BackupData } from "../types";
import type { LocalAI } from "./local-ai";
export const isRustDesktop = () => typeof window !== "undefined" && isTauri();
export async function nativeCall<T>(command:string,args?:Record<string,unknown>):Promise<T> {
  try{return await invoke<T>(command,args);}
  catch(e){throw new Error(typeof e==="string"?e:e instanceof Error?e.message:"No se pudo completar la operación nativa.");}
}
export type NativeOpened={token:string;revision:number;data:BackupData};
export const nativeVault = {
  exists:()=>nativeCall<boolean>("vault_exists"),
  create:(password:string,data:BackupData)=>nativeCall<NativeOpened>("vault_create",{password,data}),
  unlock:(password:string)=>nativeCall<NativeOpened>("vault_unlock",{password}),
  write:(token:string,revision:number,data:BackupData)=>nativeCall<number>("vault_write",{token,revision,data}),
  lock:(token:string)=>nativeCall<void>("vault_lock",{token}),
  export:(token:string)=>nativeCall<string>("vault_export",{token}),
  restore:(token:string,revision:number,raw:string,password:string)=>nativeCall<NativeOpened>("vault_restore",{token,revision,raw,password}),
  saveBackup:(token:string)=>nativeCall<boolean>("vault_save_backup",{token}),
};
/** Same narrow UI interface as the experimental Electron host; Rust owns transport. */
export function installRustBridge() {
  if(!isRustDesktop())return;
  const bridge:LocalAI={
    listModels:provider=>nativeCall("ai_list_models",{provider}),
    plan:input=>nativeCall("ai_plan",{input}),
    interpret:input=>nativeCall("ai_interpret",{input}),
    setup:action=>nativeCall("ai_setup",{action}),
    pull:model=>nativeCall("ai_pull",{model}),
    downloadStatus:()=>nativeCall("ai_pull_status"),
    cancelPull:()=>nativeCall("ai_cancel_pull"),
  };
  Object.defineProperty(window,"contaPlusLocalAI",{value:Object.freeze(bridge),configurable:false,writable:false});
  // Some WKWebView versions don't expose randomUUID on custom app schemes.
  // Use only cryptographic randomness, never Math.random.
  if(typeof globalThis.crypto?.randomUUID !== "function"&&typeof globalThis.crypto?.getRandomValues === "function"){
    Object.defineProperty(crypto,"randomUUID",{value:()=>{
      const b=crypto.getRandomValues(new Uint8Array(16));b[6]=(b[6]!&15)|64;b[8]=(b[8]!&63)|128;
      const h=Array.from(b,n=>n.toString(16).padStart(2,"0")).join("");
      return h.slice(0,8)+"-"+h.slice(8,12)+"-"+h.slice(12,16)+"-"+h.slice(16,20)+"-"+h.slice(20);
    }});
  }
}
