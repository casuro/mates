import * as Notifications from "expo-notifications";
import { writeAccountId } from "./account-store";
import { endSignIn } from "./auth";
import { onDisconnect } from "./connection";
import { unregisterPush } from "./push";
import { clearQueuedMessages } from "./use-message-queue";

// What happens to what the phone kept of a place when it leaves it, by
// signing out or for another place. In this order: taking the phone off its
// notifications needs the sign-in, and whatever the server says, what is on
// the phone goes. A Mac's own is in src/mac.

/** What belongs to the person signed in, beside the sign-in itself. */
export async function forgetPerson(): Promise<void> {
  clearQueuedMessages();
  await writeAccountId(null);
}

onDisconnect(async (was) => {
  if (was.kind !== "mac") await unregisterPush();
});
onDisconnect(async (was) => {
  if (was.kind === "mac") return;
  await forgetPerson();
  // What is still in Notification Center opens chats of the place left.
  await Notifications.dismissAllNotificationsAsync();
});
onDisconnect(endSignIn);
