import type { DuplicateRow } from "@/api/customReports";

export type DuplicateStatus = "mojlig" | "atgardad" | "inte";
export const DUPLICATE_STATUSES: DuplicateStatus[] = ["mojlig", "atgardad", "inte"];

/** Where a pair stands. One object gone (removed or archived) means the pair
 *  has been dealt with – that wins over a decision, since there is no longer
 *  anything to decide. */
export function duplicateStatus(r: Pick<DuplicateRow, "a" | "b" | "beslut">): DuplicateStatus {
  if (!r.a || !r.b) return "atgardad";
  return r.beslut?.val === "avstå" ? "inte" : "mojlig";
}
