import { useCallback, useEffect, useRef } from "react";
import * as Application from "expo-application";
import Constants from "expo-constants";
import * as Device from "expo-device";
import * as Notifications from "expo-notifications";
import { usePathname, useRouter } from "expo-router";
import { useMutation } from "convex/react";
import { mateToOpen } from "@/components/approvals/request";
import { api, currentConvex, type Id } from "./convex";
import "./chat-in-view";
import { useSession } from "./session";

// Push notifications (targets/notification-service): a mate's reply
// when its chat is not in view, and a mate waiting on an approval. Convex
// decides and sends (apps/web/convex/mates/push.ts); this is the phone's
// half: asking permission once the person is signed in and in an account
// (in place of waiting for a first message), handing
// its Expo push token to Convex, taking it back at
// sign-out, and opening what a tapped notification is about. A banner is
// kept off the chat that is already on screen by chat-in-view.ts. A server
// of somebody's own sends them the same way.

/** The token this phone last registered, to hand back at sign-out. */
let registered: string | null = null;

/** This phone's Expo push token, once notifications are allowed; `ask` raises iOS's question if it was never answered. */
async function pushToken(ask: boolean): Promise<string | null> {
  // The Simulator has no push service.
  if (!Device.isDevice) return null;
  let { status, canAskAgain } = await Notifications.getPermissionsAsync();
  if (status !== "granted" && ask && canAskAgain) ({ status, canAskAgain } = await Notifications.requestPermissionsAsync());
  if (status !== "granted") return null;
  const projectId = (Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined)?.eas?.projectId;
  return (await Notifications.getExpoPushTokenAsync(projectId ? { projectId } : undefined)).data;
}

/**
 * Registers this phone for the signed-in person. With `ask`, iOS's
 * permission question comes up first if it has never been answered. Never
 * throws; a phone that could not be registered is simply not notified.
 */
function useEnablePush(): (ask: boolean) => void {
  const register = useMutation(api.mates.push.register);
  return useCallback(
    (ask: boolean) => {
      void (async () => {
        const token = await pushToken(ask);
        if (!token) return;
        await register({ token, build: Application.nativeBuildVersion ?? undefined });
        registered = token;
      })().catch(() => undefined);
    },
    [register],
  );
}

/** Without a connection, Convex would keep it for later, and the person waits. */
const UNREGISTER_WAIT = 4_000;

/** Takes this phone off the person's notifications, while they are still signed in (leaving.ts). */
export async function unregisterPush(): Promise<void> {
  const token = registered;
  registered = null;
  if (!token) return;
  await Promise.race([
    currentConvex()?.mutation(api.mates.push.unregister, { token }).catch(() => undefined),
    new Promise((done) => setTimeout(done, UNREGISTER_WAIT)),
  ]);
}

/**
 * Mounted once behind sign-in: asks for notifications as soon as an
 * account is settled (iOS asks once; after that this only keeps the phone
 * registered), and opens what a tapped notification is about, in the
 * account it belongs to.
 */
export function usePush(): void {
  const router = useRouter();
  const session = useSession();
  const enable = useEnablePush();
  const pathname = usePathname();
  const here = useRef(pathname);
  useEffect(() => {
    here.current = pathname;
  }, [pathname]);
  const selectAccount = session.status === "ready" ? session.selectAccount : null;
  const accountId = session.status === "ready" ? session.account._id : null;

  // Once an account is settled: before that there may be no one to register for.
  useEffect(() => {
    if (accountId) enable(true);
  }, [enable, accountId]);

  useEffect(() => {
    if (!selectAccount) return;
    const open = (response: Notifications.NotificationResponse | null) => {
      const data = response?.notification.request.content.data as
        | { accountId?: string; mateId?: string; channelId?: string; sender?: string }
        | undefined;
      if (!data) return;
      if (data.accountId && data.accountId !== accountId) selectAccount(data.accountId as Id<"organizations">);
      const mateId = mateToOpen(data);
      if (mateId) {
        // Already there: a second copy of the chat would only be in the way back.
        if (here.current !== `/mate/${mateId}`) router.push({ pathname: "/mate/[mateId]", params: { mateId } });
      } else if (data.channelId) router.push({ pathname: "/channel/[channelId]", params: { channelId: data.channelId } });
    };
    // The tap that opened the app, then any while it runs.
    const opened = Notifications.getLastNotificationResponse();
    if (opened) {
      Notifications.clearLastNotificationResponse();
      open(opened);
    }
    const subscription = Notifications.addNotificationResponseReceivedListener(open);
    return () => subscription.remove();
    // The account in use is read at the tap, not a reason to listen again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router, selectAccount]);
}
