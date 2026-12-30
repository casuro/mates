import * as WebBrowser from "expo-web-browser";
import { Linking } from "react-native";
import { SUPPORT_EMAIL } from "./instance";

// The pages and the address a person is pointed to from inside the app.
export { PRIVACY_URL, SUPPORT_EMAIL, TERMS_URL } from "./instance";

/** Opens a page of ours in the in-app browser. */
export function openPage(url: string): void {
  void WebBrowser.openBrowserAsync(url).catch(() => undefined);
}

export function emailSupport(): void {
  void Linking.openURL(`mailto:${SUPPORT_EMAIL}`).catch(() => undefined);
}
