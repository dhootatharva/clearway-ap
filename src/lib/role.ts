import { cookies } from "next/headers";
import type { Owner } from "./types";

export const ROLE_LABEL: Record<Owner, string> = { clerk: "AP clerk", buyer: "Buyer", controller: "Controller" };

export async function getRole(): Promise<Owner> {
  const value = (await cookies()).get("role")?.value;
  return value === "buyer" || value === "controller" ? value : "clerk";
}
