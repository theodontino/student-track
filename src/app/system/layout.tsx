import { Settings2 } from "lucide-react";
import SystemNav from "@/features/system/SystemNav";
import "./settings.css";

export default function SystemLayout({children}:{children:React.ReactNode}){
  return <div className="system-center st-settings">
    <aside><h1><Settings2 size={18}/>系统中心</h1><SystemNav/></aside>
    <div className="settings-body">{children}</div>
  </div>;
}
