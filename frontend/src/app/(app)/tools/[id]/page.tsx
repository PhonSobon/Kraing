import LIST from "../../../../../public/tools.json";
import { ToolPage } from "@/components/ToolPage";

export const dynamicParams = false;
export const generateStaticParams = () => LIST.map(t => ({ id: t.id }));
export default async function Page({ params }: { params: Promise<{ id: string }> }) { return <ToolPage id={(await params).id} />; }
