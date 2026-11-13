import { useEffect } from "react";
import { useSession } from "../session";

/** A 401 from a search means the session ended: refresh() finds no session, so the route guard goes to sign-in. */
export function useExpiredSession(errorStatus: number | null) {
  const { refresh } = useSession();
  useEffect(() => { if (errorStatus === 401) void refresh(); }, [errorStatus, refresh]);
}
