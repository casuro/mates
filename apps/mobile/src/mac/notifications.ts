import Constants from "expo-constants";
import * as Device from "expo-device";
import * as Notifications from "expo-notifications";
import { useRouter } from "expo-router";
import { useEffect, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import "@/lib/chat-in-view";
import { useNotifyWish } from "./notify-wish";
import { useMac, useMacPart } from "./provider";

// Notifications from the Mac: it sends them itself, to the Expo push token
// this phone hands it. The app then only has to open the chat a tapped one
// is about; lib/chat-in-view.ts keeps the banner off the chat on screen.

/** Why there are none although the person wants them. */
export type NotifyProblem = "denied" | "failed" | null;

async function pushToken(): Promise<{ token: string | null; problem: NotifyProblem }> {
  // The Simulator has no push service.
  if (!Device.isDevice) return { token: null, problem: "failed" };
  try {
    let { status, canAskAgain } = await Notifications.getPermissionsAsync();
    if (status !== "granted" && canAskAgain) ({ status, canAskAgain } = await Notifications.requestPermissionsAsync());
    if (status !== "granted") return { token: null, problem: "denied" };
    const projectId = (Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined)?.eas?.projectId;
    return { token: (await Notifications.getExpoPushTokenAsync(projectId ? { projectId } : undefined)).data, problem: null };
  } catch {
    return { token: null, problem: "failed" };
  }
}

let problem: NotifyProblem = null;
const listeners = new Set<() => void>();
function setProblem(next: NotifyProblem) {
  problem = next;
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
export const useNotifyProblem = (): NotifyProblem => useSyncExternalStore(subscribe, () => problem);

/** Mounted once: tells the Mac where to send them, and with what in them, or to send none. */
export function useNotifyMac(): void {
  const mac = useMac();
  const { on, words } = useNotifyWish();
  // Not before the Mac is there: the question comes when it makes sense.
  const ready = useMacPart((now) => now.link.at === "ready");
  useEffect(() => {
    if (!ready) return;
    if (!on) {
      setProblem(null);
      mac.notify(null);
      return;
    }
    let left = false;
    const tell = async () => {
      const { token, problem } = await pushToken();
      if (left) return;
      setProblem(problem);
      // Not allowed any more: the Mac stops trying. Not found out: it keeps to what it knows.
      if (token) mac.notify({ token, words });
      else if (problem === "denied") mac.notify(null);
    };
    void tell();
    // Back from the iPhone's Settings, where it may have been allowed.
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active" && problem) void tell();
    });
    return () => {
      left = true;
      subscription.remove();
    };
  }, [mac, ready, on, words]);
}

/** Opens the chat a tapped notification of the Mac is about. */
export function useOpenTapped(): void {
  const router = useRouter();
  useEffect(() => {
    const open = (response: Notifications.NotificationResponse | null): boolean => {
      const data = response?.notification.request.content.data as { mateId?: unknown; mac?: unknown } | undefined;
      if (data?.mac !== true || typeof data.mateId !== "string") return false;
      // The chat it is about may be open already.
      router.navigate({ pathname: "/on-mac/mate/[mateId]", params: { mateId: data.mateId } });
      return true;
    };
    // The tap that opened the app, then any while it runs.
    if (open(Notifications.getLastNotificationResponse())) Notifications.clearLastNotificationResponse();
    const subscription = Notifications.addNotificationResponseReceivedListener(open);
    return () => subscription.remove();
  }, [router]);
}
