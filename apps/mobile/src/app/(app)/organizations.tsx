import { FlatList, Pressable, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
// One icon at a time; the types for this path come from tsconfig.json.
import { CheckIcon } from "phosphor-react-native/src/icons/Check";
import { Avatar } from "@/components/avatar";
import { accountKind, useSession } from "@/lib/session";
import { font, space, useTheme } from "@/lib/theme";

// The organisations the person belongs to, to switch between, as the web's
// account switcher lists them. Picking one takes the whole app there and
// returns to where the person was.
export default function Organizations() {
  const theme = useTheme();
  const router = useRouter();
  const session = useSession();
  if (session.status !== "ready") return null;
  const { account, accounts, unavailable, selectAccount } = session;

  return (
    <FlatList
      contentInsetAdjustmentBehavior="automatic"
      style={{ backgroundColor: theme.background }}
      contentContainerStyle={styles.list}
      data={accounts}
      keyExtractor={(item) => item._id}
      renderItem={({ item }) => {
        const current = item._id === account._id;
        // A membership that is not active yet: invited, or synced from an ATS.
        const refused = unavailable.has(item._id);
        return (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: current, disabled: refused }}
            disabled={refused}
            onPress={() => {
              if (!current) selectAccount(item._id);
              router.back();
            }}
            style={({ pressed }) => [styles.row, pressed && { backgroundColor: theme.muted }, refused && styles.dim]}>
            <Avatar uri={item.imageUrl} name={item.name} size={44} square />
            <View style={styles.text}>
              <Text numberOfLines={1} style={[styles.name, { color: theme.ink }]}>
                {item.name}
              </Text>
              <Text style={[styles.kind, { color: theme.inkSoft }]}>
                {refused ? "Not available yet" : accountKind()}
              </Text>
            </View>
            {current ? <CheckIcon size={18} color={theme.ink} weight="bold" /> : null}
          </Pressable>
        );
      }}
    />
  );
}

const styles = StyleSheet.create({
  list: { paddingHorizontal: space.sm, paddingTop: space.sm, paddingBottom: space.xxl },
  row: { flexDirection: "row", alignItems: "center", gap: 14, minHeight: 68, paddingHorizontal: space.md, paddingVertical: space.md, borderRadius: 18 },
  text: { flex: 1, gap: 2 },
  name: { fontFamily: font.medium, fontSize: 16, lineHeight: 21 },
  kind: { fontFamily: font.regular, fontSize: 13 },
  dim: { opacity: 0.45 },
});
