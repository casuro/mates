import { useState } from "react";
import { ActivityIndicator, Alert, Image, Linking, Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useMutation, useQuery } from "convex/react";
// One icon at a time; the types for these paths come from tsconfig.json.
import { PhoneIncomingIcon } from "phosphor-react-native/src/icons/PhoneIncoming";
import { PhoneOutgoingIcon } from "phosphor-react-native/src/icons/PhoneOutgoing";
import { Button } from "@/components/button";
import { api, type Doc } from "@/lib/convex";
import { env } from "@/lib/env";
import { CHARACTER_PORTRAITS } from "@/lib/mascot-characters";
import { callLine, callParty, usNumber } from "@/lib/mate-chat";
import { mateCharacter } from "@/lib/mate-look";
import { font, radius, space, useTheme } from "@/lib/theme";
import { listWhen } from "@/lib/when";

// A mate's card, from its name in the chat's header: the mate on the phone,
// its number and the last few calls on it (the web's Phone tab,
// components/mates/mate-phone.tsx, in brief), and the way to delete it.
//
// A number is bought on the web: it is billed monthly through the
// account's plan there, and the app sells nothing (App Store guideline
// 3.1.1). So a mate without one is offered a link out to its Phone tab,
// with no price here; the link is allowed on the United States storefront.

const CALLS = 5;

export function MateSheet({
  mate,
  open,
  onClose,
  onDeleted,
}: {
  mate: Doc<"mates">;
  open: boolean;
  onClose(): void;
  /** The mate is gone: leave its chat. */
  onDeleted(): void;
}) {
  const theme = useTheme();
  // Asked only while the card is up.
  const phone = useQuery(api.mates.phone.line, open ? { mateId: mate._id } : "skip");
  const request = useQuery(api.mates.phoneRequests.forMate, open ? { mateId: mate._id } : "skip");
  const line = phone?.line ?? null;
  const calls = useQuery(api.mates.phone.calls, open && line ? { mateId: mate._id, limit: CALLS } : "skip");
  const remove = useMutation(api.mates.index.remove);
  const [deleting, setDeleting] = useState(false);

  const askToDelete = () => {
    Alert.alert(
      `Delete ${mate.name}?`,
      [
        "The conversation and its routines go with it.",
        ...(line ? [`Its phone number, ${usNumber(line.phoneNumber)}, is given back at once and cannot be recovered.`] : []),
      ].join(" "),
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: () => {
            setDeleting(true);
            remove({ mateId: mate._id }).then(onDeleted, () => {
              setDeleting(false);
              Alert.alert("Not deleted", "Check your connection and try again.");
            });
          },
        },
      ],
    );
  };

  return (
    <Modal visible={open} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View style={[styles.sheet, { backgroundColor: theme.background }]}>
        <View style={styles.head}>
          <Pressable accessibilityRole="button" hitSlop={10} onPress={onClose} style={styles.done}>
            <Text style={[styles.doneLabel, { color: theme.ink }]}>Done</Text>
          </Pressable>
        </View>
        <ScrollView contentContainerStyle={styles.body}>
          <View style={styles.who}>
            <Image source={CHARACTER_PORTRAITS[mateCharacter(mate._id, mate.shape)].phone} style={styles.portrait} accessibilityIgnoresInvertColors />
            <Text style={[styles.name, { color: theme.ink }]}>{mate.name}</Text>
            {phone === undefined ? (
              <ActivityIndicator color={theme.inkFaint} />
            ) : line ? (
              <>
                <Text selectable style={[styles.number, { color: theme.ink }]}>
                  {usNumber(line.phoneNumber)}
                </Text>
                <Text style={[styles.hint, { color: theme.inkSoft }]}>
                  {line.status === "releasing" && line.releaseAt
                    ? `Answering until ${new Date(line.releaseAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}`
                    : line.status === "provisioning"
                      ? "Being set up"
                      : "Answering calls"}
                </Text>
              </>
            ) : (
              <Text style={[styles.hint, { color: theme.inkSoft }]}>
                {request?.status === "pending"
                  ? `Waiting for an admin to approve ${usNumber(request.phoneNumber)}`
                  : "No phone number"}
              </Text>
            )}
          </View>

          {phone && !line && phone.configured && request?.status !== "pending" ? (
            <View style={styles.setup}>
              <Button
                label="Set up a phone number"
                kind="quiet"
                onPress={() => void Linking.openURL(`${env.appUrl}/mates/${mate._id}?tab=phone`).catch(() => undefined)}
              />
              <Text style={[styles.note, { color: theme.inkFaint }]}>Opens Mates on the web.</Text>
            </View>
          ) : null}

          {line ? (
            <>
              <Text style={[styles.heading, { color: theme.inkFaint }]}>Recent calls</Text>
              <View style={[styles.group, { backgroundColor: theme.muted }]}>
                {calls === undefined ? (
                  <View style={styles.row}>
                    <ActivityIndicator color={theme.inkFaint} />
                  </View>
                ) : calls.length === 0 ? (
                  <View style={styles.row}>
                    <Text style={[styles.hint, { color: theme.inkSoft }]}>No calls yet.</Text>
                  </View>
                ) : (
                  calls.map((call, i) => {
                    const missed = call.outcome === "missed" || call.outcome === "failed";
                    const Icon = call.direction === "inbound" ? PhoneIncomingIcon : PhoneOutgoingIcon;
                    return (
                      <View
                        key={call._id}
                        style={[styles.row, i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.hairline }]}>
                        <Icon size={18} weight="fill" color={missed ? theme.danger : theme.inkFaint} />
                        <View style={styles.rowText}>
                          <Text numberOfLines={1} style={[styles.rowName, { color: missed ? theme.danger : theme.ink }]}>
                            {callParty(call)}
                          </Text>
                          <Text numberOfLines={1} style={[styles.rowHint, { color: theme.inkSoft }]}>
                            {callLine(call)}
                          </Text>
                        </View>
                        <Text style={[styles.rowHint, { color: theme.inkFaint }]}>{listWhen(call.startedAt)}</Text>
                      </View>
                    );
                  })
                )}
              </View>
            </>
          ) : null}

          <Pressable
            accessibilityRole="button"
            accessibilityState={{ disabled: deleting, busy: deleting }}
            disabled={deleting}
            onPress={askToDelete}
            style={({ pressed }) => [styles.delete, { backgroundColor: pressed ? theme.mutedPressed : theme.muted }]}>
            {deleting ? <ActivityIndicator color={theme.danger} /> : <Text style={[styles.deleteLabel, { color: theme.danger }]}>Delete mate</Text>}
          </Pressable>
        </ScrollView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  sheet: { flex: 1 },
  head: { height: 56 },
  done: { position: "absolute", right: space.lg, top: 6, height: 44, justifyContent: "center" },
  doneLabel: { fontFamily: font.medium, fontSize: 16 },
  body: { padding: space.page, paddingBottom: 48 },
  who: { alignItems: "center", gap: space.xs },
  portrait: { width: 148, height: 148, marginBottom: space.sm },
  name: { fontFamily: font.semibold, fontSize: 22, lineHeight: 28, textAlign: "center" },
  number: { fontFamily: font.medium, fontSize: 18, lineHeight: 24, marginTop: space.xs },
  hint: { fontFamily: font.regular, fontSize: 15, lineHeight: 21, textAlign: "center" },
  setup: { marginTop: space.xl, gap: space.sm },
  note: { fontFamily: font.regular, fontSize: 13, lineHeight: 18, textAlign: "center" },
  heading: { fontFamily: font.regular, fontSize: 13, marginTop: 28, marginBottom: space.sm, paddingHorizontal: space.xs },
  group: { borderRadius: radius.md, overflow: "hidden" },
  row: { flexDirection: "row", alignItems: "center", gap: space.md, minHeight: 56, paddingHorizontal: space.lg, paddingVertical: space.sm },
  rowText: { flex: 1, gap: 2 },
  rowName: { fontFamily: font.medium, fontSize: 16 },
  rowHint: { fontFamily: font.regular, fontSize: 13 },
  delete: { marginTop: 40, minHeight: 52, borderRadius: radius.md, alignItems: "center", justifyContent: "center" },
  deleteLabel: { fontFamily: font.medium, fontSize: 16 },
});
