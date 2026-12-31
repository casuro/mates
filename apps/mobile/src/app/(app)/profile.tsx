import { useState } from "react";
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useQuery } from "convex/react";
import { UserIcon } from "phosphor-react-native/src/icons/User";
import { Avatar } from "@/components/avatar";
import { sessionToken, usePerson } from "@/lib/auth";
import { disconnect, useOwnServer } from "@/lib/connection";
import { api } from "@/lib/convex";
import { env } from "@/lib/env";
import { font, radius, space, useTheme } from "@/lib/theme";

// The person signed in, and deleting their account (App Store guideline
// 5.1.1(v)): what it would do comes from the server (core/users/deletion.ts
// check), it is confirmed by typing DELETE, and the web deletes it
// (POST /api/account/delete) before the app signs out.

export default function Profile() {
  const theme = useTheme();
  const person = usePerson();
  const own = useOwnServer();
  const deletion = useQuery(api.core.users.deletion.check);
  const [deleting, setDeleting] = useState(false);

  const name = person?.fullName || person?.firstName || "You";
  const email = person?.email ?? "";

  const deleteAccount = async () => {
    setDeleting(true);
    try {
      const token = await sessionToken();
      const res = await fetch(`${env.appUrl}/api/account/delete`, {
        method: "POST",
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (res.ok) {
        await disconnect();
        return;
      }
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      Alert.alert("Account not deleted", body?.error ?? "Something went wrong. Try again.");
    } catch {
      Alert.alert("Account not deleted", "Check your connection and try again.");
    }
    setDeleting(false);
  };

  const askToDelete = () => {
    if (!deletion) return;
    if (deletion.blocked) {
      Alert.alert("You can't delete your account yet", deletion.blocked);
      return;
    }
    const goes = deletion.removes.map((org) => org.name);
    const lines = [
      own && goes.length
        ? `You are the only one on ${goes.join(" and ")}. This deletes everything on it: every mate, app and conversation.`
        : own
          ? "This deletes your account on this server, with your mates and conversations."
          : `This deletes ${goes.length ? goes.join(" and ") : "your account"}, with every mate, app and conversation in it.`,
      ...(deletion.leaves.length && !own ? [`You'll leave ${deletion.leaves.join(", ")}, and your mates there are deleted.`] : []),
      "This can't be undone. Type DELETE to confirm.",
    ];
    Alert.prompt(
      "Delete your account?",
      lines.join("\n\n"),
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: (typed?: string) => {
            if (typed?.trim().toUpperCase() === "DELETE") void deleteAccount();
            else Alert.alert("Account not deleted", "Type DELETE to confirm.");
          },
        },
      ],
      "plain-text",
    );
  };

  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      style={{ backgroundColor: theme.background }}
      contentContainerStyle={styles.page}>
      <View style={styles.person}>
        <Avatar uri={person?.imageUrl} name={name} size={80} fallback={<UserIcon size={36} color={theme.inkSoft} />} />
        <Text style={[styles.name, { color: theme.ink }]}>{name}</Text>
        {email ? <Text style={[styles.detail, { color: theme.inkSoft }]}>{email}</Text> : null}
      </View>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Delete account"
        accessibilityState={{ disabled: !deletion || deleting, busy: deleting }}
        disabled={!deletion || deleting}
        onPress={askToDelete}
        style={({ pressed }) => [styles.delete, pressed && { opacity: 0.6 }]}>
        {deleting ? (
          <ActivityIndicator color={theme.danger} />
        ) : (
          <Text style={[styles.detail, { color: theme.danger }]}>Delete account</Text>
        )}
      </Pressable>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { padding: space.page, paddingBottom: space.xxl },
  person: { alignItems: "center", gap: 4, paddingVertical: space.lg },
  name: { fontFamily: font.medium, fontSize: 20, lineHeight: 26, marginTop: space.md, textAlign: "center" },
  detail: { fontFamily: font.regular, fontSize: 14, lineHeight: 19, textAlign: "center" },
  delete: { alignSelf: "center", minHeight: 44, justifyContent: "center", paddingHorizontal: space.lg, marginTop: 28, borderRadius: radius.card - 4 },
});
