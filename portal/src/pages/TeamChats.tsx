import { useParams } from "react-router";
import { TeamChat } from "../components/TeamChat";

/** The technician's own chat with the office. */
export const OfficeMessages = () => <TeamChat base="/api/technician/messages" title={() => "پیام‌های دفتر"} />;

/** The office's chat with one technician, opened from the team page or the bell. */
export function AdminTeamChat() {
  const { id } = useParams();
  return <TeamChat key={id} office base={`/api/admin/team/${id}/messages`} title={(name) => (name ? `گفت‌وگو با ${name}` : "گفت‌وگو")} />;
}
