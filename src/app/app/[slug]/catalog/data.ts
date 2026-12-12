import "server-only";
import { moduleGate } from "@/lib/module-gate";
export type { Gate } from "@/lib/module-gate";

export const catalogGate = (slug: string) => moduleGate(slug, "catalog");
