import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiClient } from "./client";
import { adminNotificationsKey } from "./adminNotifications";
import { nodeKeys } from "./nodes";

/** A proposed new object, waiting for (or past) an editor's decision. */
export interface ObjectProposal {
  id: string;
  node_type: string;
  name: string;
  description: string | null;
  comment: string | null;
  proposed_by: string | null;
  status: "pending" | "approved" | "rejected" | "withdrawn";
  created_at: string;
  resolved_by: string | null;
  resolved_at: string | null;
  resolution_note: string | null;
  node_id: string | null;
}

/** Something that already goes by a similar name. */
export interface SimilarEntry {
  kind: "object" | "proposal";
  id: string;
  name: string;
  node_type: string;
  score: number;
}

/** What already goes by a similar name — asked while the name is typed. */
export function useSimilarObjects(nodeType: string, name: string) {
  const asked = name.trim();
  return useQuery({
    queryKey: ["object-proposals", "similar", nodeType, asked.toLowerCase()],
    queryFn: async () => {
      const { data } = await apiClient.get<SimilarEntry[]>("/object-proposals/similar", {
        params: { node_type: nodeType, name: asked },
      });
      return data;
    },
    enabled: asked.length >= 2,
    staleTime: 30_000,
  });
}

export function useProposeObject() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { node_type: string; name: string; description: string | null; comment: string | null }) =>
      apiClient.post<ObjectProposal>("/object-proposals", body).then((r) => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: adminNotificationsKey });
      qc.invalidateQueries({ queryKey: ["object-proposals"] });
    },
  });
}

export function useResolveObjectProposal() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, outcome, note }: { id: string; outcome: "approved" | "rejected"; note: string | null }) =>
      apiClient.post<ObjectProposal>(`/object-proposals/${id}/resolve`, { outcome, note }).then((r) => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: adminNotificationsKey });
      qc.invalidateQueries({ queryKey: ["object-proposals"] });
      qc.invalidateQueries({ queryKey: nodeKeys.all });
    },
  });
}
