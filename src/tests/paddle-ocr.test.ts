import {it,expect,vi} from "vitest";
import {fillMissingText,type ParsedPageInfo} from "@/lib/question-bank/paper-parser";
import {recognizeMissing} from "@/lib/question-bank/paddle-ocr";
vi.mock("@/lib/question-bank/paddle-ocr",()=>({paddleHome:()=>"/test",recognizeMissing:vi.fn()}));
const empty:ParsedPageInfo={pageNumber:2,hasText:false,width:200,height:300,diagramHints:[],textLines:[]};
const native={...empty,pageNumber:1,hasText:true,textLines:[{text:"原题",page:1,x:1,y:1,width:10,height:12}]};
it("only fills missing pages and keeps previously rendered rasters",async()=>{
 vi.mocked(recognizeMissing).mockResolvedValueOnce({status:"success",pageImages:[],pages:[1,2].map(pageNumber=>({pageNumber,width:100,height:150})),
 lines:[{kind:"paddle_ocr",page:2,text:"合成",x:10,y:10,width:30,height:12}],visuals:[]});
 const r=await fillMissingText(Buffer.from("sample"),[native,empty]);
 expect(recognizeMissing).toHaveBeenCalledWith(expect.any(Buffer),[2],false,false);
 expect(r.pages[0]).toBe(native);
 expect(r.images).toBeUndefined();
 expect(r.pages[1].textLines[0].x).toBe(20);
 expect(r.notice).toContain("补读 1 页");
});
it("reports OCR failures while preserving every page",async()=>{
 vi.mocked(recognizeMissing).mockRejectedValueOnce(new Error("failed"));
 const r=await fillMissingText(Buffer.from("sample"),[native,empty]);
 expect(r.pages).toEqual([native,empty]);
 expect(r.notice).toContain("未完成");
});
it("analyzes native pages without requesting OCR, keeping text and rescaling image locations",async()=>{
 vi.mocked(recognizeMissing).mockResolvedValueOnce({status:"success",pageImages:[],pages:[{pageNumber:1,width:100,height:150}],
 lines:[],visuals:[{kind:"picture",page:1,x:10,y:15,width:40,height:50}]});
 const r=await fillMissingText(Buffer.from("sample"),[native],false,true);
 expect(recognizeMissing).toHaveBeenLastCalledWith(expect.any(Buffer),[],false,true);
 expect(r.pages[0].textLines).toEqual(native.textLines);
 expect(r.pages[0].diagramHints[0].rect).toEqual({page:1,x:20,y:30,w:80,h:100});
 expect(r.notice).toBeUndefined();
});
