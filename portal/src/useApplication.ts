import { useCallback, useEffect, useState } from "react";
import { api } from "./api";

export interface Overview {
  status: string; submittedAt: string | null; decisionReason: string | null; requestedItems: string[]; requestMessage: string | null;
  reapplyAfter: string | null;
  contact: { name: string; email: string; emailVerified: boolean; phoneNumber: string | null; phoneNumberVerified: boolean };
  profile: { skills: string[]; tools: string[]; yearsExperience: number | null; workHistory: string | null; onSite: boolean;
             serviceArea: string | null; preferredHours: string | null; languages: string[]; bio: string | null } | null;
  documents: { id: string; type: string; originalName: string; mimeType: string; size: number; createdAt: string }[];
  missing: string[]; requiredDocuments: string[];
  declarations: { key: string; title: string; version: string; acceptedAt: string | null }[];
}

/** `key`: what else the answer hangs on; a new value reads it again. */
export function useApplication(key = "") {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<unknown>(null);
  const reload = useCallback(async () => {
    try { setData(await api<Overview>("/api/applications/me")); setError(null); } catch (e) { setError(e); }
  }, []);
  useEffect(() => { void reload(); }, [reload, key]);
  return { data, error, reload };
}
