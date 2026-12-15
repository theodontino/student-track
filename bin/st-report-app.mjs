export const uri="ui://student-track/report-v1.html";
export const mimeType="text/html;profile=mcp-app";
// The sandbox receives only the tool result. No token, network or arbitrary HTML.
export const html=`<!DOCTYPE html><html lang="zh"><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>:root{color-scheme:light dark}body{margin:12px;font:14px system-ui;color:var(--color-text-primary,CanvasText)}header{display:flex;gap:8px;align-items:center}input{min-width:0;flex:1}input,button{border:1px solid GrayText;border-radius:6px;padding:6px}pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit;line-height:1.65;max-height:52vh;overflow:auto}</style>
<header><b>教学报表</b><input type="search" aria-label="筛选报表" placeholder="筛选当前结果"><button disabled>在 ST 打开</button></header>
<pre aria-live="polite">等候已授权报表…</pre>
<script>
const out=document.querySelector("pre"),search=document.querySelector("input"),openButton=document.querySelector("button");
let lines=[],url="",origin="*",serial=1;
const send=(method,params,id)=>parent.postMessage({jsonrpc:"2.0",method,params,...(id?{id}:{})},origin);
function draw(){out.textContent=lines.filter(line=>line.includes(search.value)).join("\\n")||"无匹配内容";}
search.oninput=draw;
openButton.onclick=()=>{if(url)send("ui/open-link",{url},++serial)};
addEventListener("message",({source,origin:from,data:m})=>{
  if(source!==parent||!m||m.jsonrpc!=="2.0"||(origin!=="*"&&from!==origin))return;
  if(m.id===1&&m.result){
    if(from!=="null")origin=from;
    const theme=m.result.hostContext?.theme;
    if(["dark","light"].includes(theme))document.documentElement.style.colorScheme=theme;
    send("ui/notifications/initialized",{});
  }
  if(m.method==="ui/notifications/tool-result"){
    const value=m.params?.structuredContent;
    const root=value?.surface?.createSurface?.components?.[0];
    if(root?.component!=="Text"||typeof root.text!=="string")return;
    lines=root.text.split("\\n");draw();
    url=/^http:\\/\\/(localhost|127\\.0\\.0\\.1|\\[::1\\])(:[0-9]+)?\\/b4-workspace\\?/.test(value.link)?value.link:"";
    openButton.disabled=!url;
  }
  if(m.method==="ui/resource-teardown")parent.postMessage({jsonrpc:"2.0",id:m.id,result:{}},origin);
});
new ResizeObserver(()=>send("ui/notifications/size-changed",{height:document.body.scrollHeight+24})).observe(document.body);
send("ui/initialize",{protocolVersion:"2026-01-26",appInfo:{name:"student-track-report",version:"1.0.0"},appCapabilities:{}},1);
</script></html>`;
