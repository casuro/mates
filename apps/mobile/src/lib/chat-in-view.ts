import * as Notifications from "expo-notifications";

// A banner stays off the chat that is already on screen, whichever place the
// phone is connected to: iOS takes one answer for the whole app.

/** The mate whose chat is on screen, so its own replies raise no banner. */
let chatInView: string | null = null;
export function setChatInView(mateId: string | null): void {
  chatInView = mateId;
}

Notifications.setNotificationHandler({
  handleNotification: async (notification) => {
    const mateId = notification.request.content.data?.mateId;
    const show = !(typeof mateId === "string" && mateId === chatInView);
    return { shouldShowBanner: show, shouldShowList: show, shouldPlaySound: show, shouldSetBadge: false };
  },
});
