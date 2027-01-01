import { Stack } from "expo-router";
import { font, useTheme } from "@/lib/theme";
import { MacAiNotice } from "@/mac/ai-notice";
import { useNotifyMac, useOpenTapped } from "@/mac/notifications";
import { useMacPart } from "@/mac/provider";
import { MacWidgets } from "@/widgets/mac";

// The app while the phone is connected to a Mac: the mates that live on it,
// their chats, and the connection. No account is needed for any of it.
export default function OnMacLayout() {
  const agreed = useMacPart((now) => now.agreed);
  // Before anything is sent to a mate, and before iOS asks about notifications: the person agrees to where it goes.
  return agreed ? <Screens /> : <MacAiNotice />;
}

function Screens() {
  const theme = useTheme();
  useNotifyMac();
  useOpenTapped();
  return (
    <>
      <MacWidgets />
      <Stack
        screenOptions={{
          headerShadowVisible: false,
          headerTintColor: theme.ink,
          headerTitleStyle: { fontFamily: font.medium, color: theme.ink },
          headerLargeTitleStyle: { fontFamily: font.semibold, color: theme.ink },
        }}>
        <Stack.Screen name="index" options={{ title: "Mates" }} />
        <Stack.Screen name="mate/[mateId]" options={{ title: "", headerBackButtonDisplayMode: "minimal" }} />
        <Stack.Screen name="settings" options={{ title: "Settings", headerBackButtonDisplayMode: "minimal" }} />
      </Stack>
    </>
  );
}

// A notification opens a chat with the list beneath it.
export const unstable_settings = { initialRouteName: "index" };
