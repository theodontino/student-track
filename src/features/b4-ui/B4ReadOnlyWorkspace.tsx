"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

const legacy:Record<string,string> = {
  "rc-profile":"teaching/interventions","rc-policy":"classes/policy","rc-feedback":"clients/relationships",
  "rc-prep":"teaching/prep","rc-relationship":"clients/relationships","rc-operations":"approvals/operations",
  "b5-pop":"students","b5-student-work":"teaching/interventions","b5-class-overview":"classes/overview",
  "b5-renewal":"clients/renewal","b5-commitments":"clients/service","b5-credit":"clients/service",
  "b5-approvals":"approvals/queue","b5-reset":"system/rules/reset","b5-teaching-tools":"teaching/methods","lesson-prep":"teaching/prep",
  students:"students", classes:"classes/overview", business:"clients/service", teaching:"teaching/schedule", approvals:"approvals/queue",
};
export function B4ReadOnlyWorkspace() {
  const router=useRouter();
  useEffect(()=>{
    const params = new URLSearchParams(location.search);
    const destination=legacy[location.hash.slice(1)]??legacy[params.get("panel")??""];
    const route=typeof destination==="string"?destination:"classes/research";
    params.delete("panel");
    const student=params.get("studentId");
    if(route==="students"){
      params.delete("studentId");
      router.replace("/students"+(student?"/"+encodeURIComponent(student):"")+"?"+params);
      return;
    }
    params.set("view",route.slice(route.lastIndexOf("/")+1));
    router.replace("/"+route.slice(0,route.lastIndexOf("/"))+"?"+params+location.hash);
  },[router]);
  return <p role="status">正在打开对应业务…</p>;
}
