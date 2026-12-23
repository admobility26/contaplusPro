import { spawnSync } from "node:child_process";
import { mkdir, cp, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"..");
const run=(file,args)=>{
  const result=spawnSync(process.execPath,[file,...args],{cwd:root,stdio:"inherit"});
  if(result.status!==0) throw new Error("Error en el proceso de compilación.");
};
run(path.join(root,"scripts/copy-ocr-assets.mjs"),[]);
run(path.join(root,"node_modules/vite/bin/vite.js"),["build","--config","vite.desktop.config.ts"]);
const stage=path.join(root,"desktop-build/stage");
await rm(stage,{recursive:true,force:true});
await mkdir(stage,{recursive:true});
await cp(path.join(root,"desktop-build/renderer"),path.join(stage,"renderer"),{recursive:true});
await cp(path.join(root,"desktop/main.cjs"),path.join(stage,"main.cjs"));
await writeFile(path.join(stage,"package.json"),JSON.stringify({
  name:"contaplus-pro-desktop",productName:"ContaPlus Pro",version:"0.3.0",description:"Asistente financiero doméstico local",main:"main.cjs",private:true
},null,2));
console.log("Aplicación de escritorio preparada en desktop-build/stage");
