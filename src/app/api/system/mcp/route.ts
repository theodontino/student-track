import {z} from "zod";
import {requireB5Actor} from "@/lib/b5-teacher-access";
import {checkBridge,hostHome,manageHost,type Host} from "@/services/mcp-hosts";
import {getProductCapabilities} from "@/lib/product-edition";

const hosts:Host[]=["workbuddy","codex"];
const schema=z.strictObject({host:z.enum(["workbuddy","codex","both"]),action:z.enum(["connect","disconnect"])});
const reply=(data:unknown,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"no-store"}});
async function handle(request:Request,write:boolean){
  const home=hostHome();
  if(!home||!getProductCapabilities().integrationSettings)return reply({available:false});
  if(request.headers.get("host")!=="127.0.0.1:3737"||request.headers.get("x-st-settings")!=="mcp"||
    (write&&request.headers.get("origin")!=="http://127.0.0.1:3737"))return reply({error:"请在本机合成环境打开设置。"},403);
  let selected:Host[]=[];
  let action:"check"|"connect"|"disconnect"="check";
  if(write){
    try{await requireB5Actor(request.headers)}catch{return reply({error:"请核对教师确认口令。"},403)}
    const parsed=schema.safeParse(await request.json().catch(()=>null));
    if(!parsed.success)return reply({error:"请指定支持的助教和操作。"},400);
    selected=parsed.data.host==="both"?hosts:[parsed.data.host];
    action=parsed.data.action;
  }
  const ready=await checkBridge(home);
  if(action==="connect"&&!ready)return reply({error:"统一 MCP 检查失败，未修改配置。"},503);
  return reply({available:true,ready,hosts:Object.fromEntries(hosts.map(h=>[h,manageHost(h,selected.includes(h)?action:"check",home)]))});
}
export const GET=(request:Request)=>handle(request,false);
export const POST=(request:Request)=>handle(request,true);
