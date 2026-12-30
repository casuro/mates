import { Button, Segments } from "../kit";
import { attempt } from "../lib";
import { useAppState } from "../panes";
import { Row, Value } from "../settings/kit";
import type { NotificationMode } from "../types";

const MODES: { id: NotificationMode; label: string }[] = [{ id: "all", label: "All" }, { id: "needs", label: "Needs you" }, { id: "off", label: "Off" }];

/** What this Mac shows a notification for. macOS may not let it show any, which it says only when one was tried. */
export function NotificationsRow() {
  const { notifications: now } = useAppState();
  if (!now) return null;
  return (
    <Row label="Notifications">
      {now.blocked
        ? <><Value>Off in macOS</Value><Button kind="quiet" small onClick={() => void attempt(window.api.openNotificationSettings())}>Open</Button></>
        : <Segments label="Notifications" value={now.mode} onChange={(mode) => void attempt(window.api.setNotifications(mode))} options={MODES} />}
    </Row>
  );
}
