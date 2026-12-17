import {spawn} from "node:child_process";
import {existsSync} from "node:fs";
import os from "node:os";
import path from "node:path";
import {getProductEdition} from "@/lib/product-edition";
import {resultSchema,type DoclingLayout} from "./docling-layout";

export function paddleHome(){
  if(process.platform!=="darwin"||process.arch!=="arm64"||process.env.NODE_ENV==="test"||
    process.env.STUDENT_TRACK_EDITION==="core"||getProductEdition()!=="full")return null;
  const home=process.env.ST_PADDLE_HOME||path.join(os.homedir(),"Library","Application Support","Student Track","Tools","paddle-vl-1.8");
  return [".verified","venv/bin/python","model/model.safetensors","inference.onnx"].every(f=>existsSync(path.join(home,f)))?home:null;
}

let queue=Promise.resolve();
export function recognizeMissing(buffer:Buffer,missing:number[],render:boolean){
  const home=paddleHome();
  if(!home||!missing.length)return Promise.resolve(null);
  const job=queue.then(()=>new Promise<DoclingLayout>((resolve,reject)=>{
    const child=spawn(path.join(home,"venv/bin/python"),[
      path.join(process.cwd(),"scripts/paddle-page-ocr.py"),home,JSON.stringify(missing),render?"render":"text"
    ],{env:{NODE_ENV:process.env.NODE_ENV,HOME:os.homedir(),PATH:"/usr/bin:/bin",LANG:"en_US.UTF-8",TMPDIR:os.tmpdir(),PYTHONDONTWRITEBYTECODE:"1"},stdio:["pipe","pipe","ignore"]});
    const chunks:Buffer[]=[];
    let size=0;
    const fail=()=>{clearTimeout(timer);child.kill();reject(new Error("本机 OCR 未完成"));};
    const timer=setTimeout(fail,Math.min(1800000,60000+missing.length*30000));
    child.stdout.on("data",(chunk:Buffer)=>{size+=chunk.length;if(size>128*1024*1024)fail();else chunks.push(chunk)});
    child.on("error",fail);
    child.stdin.on("error",fail);
    child.once("close",code=>{
      clearTimeout(timer);
      if(code!==0)return fail();
      try{resolve(resultSchema.parse(JSON.parse(Buffer.concat(chunks).toString("utf8"))))}catch{fail()}
    });
    child.stdin.end(buffer);
  }));
  queue=job.then(()=>undefined,()=>undefined);
  return job;
}
