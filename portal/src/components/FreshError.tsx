import { useEffect } from "react";
import { useLocation, useNavigate } from "react-router";
import { ApiError } from "../api";
import { useSession } from "../session";
import { ErrorNote } from "./ui";

/** ErrorNote that also sends the user to sign in again when the server wants a fresh sign-in (audit F-02). */
export function FreshError({ error }: { error: unknown }) {
  const { signOut } = useSession();
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const stale = error instanceof ApiError && error.code === "FRESH_SIGN_IN_REQUIRED";
  useEffect(() => { if (stale) void signOut().then(() => navigate(`/login?next=${encodeURIComponent(pathname + search)}`)); }, [stale, signOut, navigate, pathname, search]);
  return <ErrorNote error={error} />;
}
