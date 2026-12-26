"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const {listModels,interpret,validModel} = require("../../desktop/local-ai.cjs");
const input={message:"Compra pan 3 euros",categories:[{id:"food",name:"Alimentación",type:"expense"}]};
function mock(port,handler) {
  return new Promise((resolve,reject)=>{
    const server=http.createServer(async(req,res)=>{
      const chunks=[];
      for await(const chunk of req) chunks.push(chunk);
      const body=chunks.length?JSON.parse(Buffer.concat(chunks).toString()):null;
      handler(req,res,body);
    });
    server.on("error",reject);
    server.listen(port,"127.0.0.1",()=>resolve(server));
  });
}
function send(res,result){res.setHeader("Content-Type","application/json");res.end(JSON.stringify(result));}
test("two local providers, fixed routes, strict classification and no redirect", async()=>{
  const seen=[];
  let redirect=false;
  let invalid=false;
  let remote=false;
  const ollama=await mock(11434,(req,res,body)=>{
    seen.push(req.url);
    if(req.url==="/api/tags")return send(res,{models:[{name:"qwen:7b",size:5000},{name:"qwen:cloud",size:1},{name:"alias",size:1,remote_model:"x"}]});
    if(req.url==="/api/show")return send(res,remote?{remote_host:"https://example.com"}:{modelfile:"FROM /tmp/model"});
    if(req.url==="/api/chat"){
      assert.equal(body.stream,false);
      assert.equal(body.model,"qwen:7b");
      assert.equal(Object.keys(JSON.parse(body.messages[1].content)).sort().join(","),"categorias,texto");
      return send(res,{message:{content:JSON.stringify({type:"expense",categoryId:invalid?"invented":"food",amount:12345})}});
    }
    res.writeHead(404).end();
  });
  const lm=await mock(1234,(req,res,body)=>{
    seen.push(req.url);
    if(req.url==="/v1/models"){
      if(redirect)return res.writeHead(302,{Location:"https://example.com/"}).end();
      return send(res,{data:[{id:"qwen-7b"},{id:"remote/cloud"}]});
    }
    if(req.url==="/v1/chat/completions"){
      assert.equal(body.response_format.type,"json_schema");
      return send(res,{choices:[{message:{content:JSON.stringify({type:"expense",categoryId:"food"})}}]});
    }
    res.writeHead(404).end();
  });
  try {
    assert.equal(validModel("qwen:cloud"),false);
    assert.deepEqual(await listModels("ollama"),["qwen:7b"]);
    assert.deepEqual(await listModels("lmstudio"),["qwen-7b"]);
    assert.deepEqual(await interpret({...input,provider:"ollama",model:"qwen:7b"}),{type:"expense",categoryId:"food"});
    assert.deepEqual(await interpret({...input,provider:"lmstudio",model:"qwen-7b"}),{type:"expense",categoryId:"food"});
    await assert.rejects(interpret({...input,provider:"ollama",model:"qwen:cloud"}));
    invalid=true;
    await assert.rejects(interpret({...input,provider:"ollama",model:"qwen:7b"}));
    remote=true;
    const before=seen.filter(x=>x==="/api/chat").length;
    await assert.rejects(interpret({...input,provider:"ollama",model:"qwen:7b"}),/local/);
    assert.equal(seen.filter(x=>x==="/api/chat").length,before);
    redirect=true;
    await assert.rejects(listModels("lmstudio"),/302/);
    await assert.rejects(listModels("https://example.com"));
  }finally{ollama.close();lm.close();}
});
test("agent uses constrained intent JSON, loopback only, and fixed model pull",async()=>{
 const {plan,startPull,downloadStatus}=require("../../desktop/local-ai.cjs");
 const seen=[];
 const intent={actions:[{op:"create_account",name:"Gastos",kind:"checking",amount:null,institution:"",destination:"",billingDay:null}],query:"none",account:"",category:"",period:"",amount:null,count:null,question:"Saldo inicial"};
 const server=await mock(11434,(req,res,body)=>{
  seen.push(req.url);
  if(req.url==="/api/tags")return send(res,{models:[{name:"qwen3:8b",size:5000}]});
  if(req.url==="/api/show")return send(res,{modelfile:"FROM /tmp/model"});
  if(req.url==="/api/chat"){
   assert.equal(body.think,false);assert.equal(body.stream,false);assert.equal(body.format.properties.actions.maxItems,20);
   assert.equal(JSON.parse(body.messages[1].content).instruccion,"Crea Gastos");
   return send(res,{message:{content:JSON.stringify(intent)}});
  }
  if(req.url==="/api/pull"){
   assert.deepEqual(body,{model:"qwen3:4b",stream:true});
   res.writeHead(200,{"Content-Type":"application/x-ndjson"});res.write(JSON.stringify({status:"pulling layer",completed:5,total:10})+"\n");res.end(JSON.stringify({status:"success"})+"\n");
   return;
  }
  res.writeHead(404).end();
 });
 try{
   assert.deepEqual(await plan({provider:"ollama",model:"qwen3:8b",message:"Crea Gastos",context:{accounts:[]}}),intent);
   assert.throws(()=>startPull("arbitrary/remote"));
   assert.equal(startPull("qwen3:4b").state,"running");
   for(let i=0;i<100&&downloadStatus().state==="running";i++)await new Promise(r=>setTimeout(r,10));
   assert.equal(downloadStatus().state,"done");
   assert.deepEqual(seen,["/api/tags","/api/show","/api/chat","/api/pull"]);
 }finally{server.close();}
});
