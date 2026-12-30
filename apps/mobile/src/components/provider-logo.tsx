import { Image, StyleSheet, Text, View } from "react-native";
import { EditionMark } from "@/components/edition-mark";
import { MONO_PROVIDERS, opticalSize, providerName } from "@/lib/mate-chat";
import { PROVIDER_LOGOS } from "@/lib/provider-logos";
import { font, useTheme } from "@/lib/theme";

// A model provider's mark, as the web draws it (apps/web/src/components/ai/
// provider-logo.tsx): the multicolour ones as they are, the one-shape ones
// in the surface's ink, each at its optical size so a list of them reads as
// one size. The edition's own mark stands for its router; a provider with no mark
// gets its initials.
export function ProviderLogo({ provider, size = 16 }: { provider: string; size?: number }) {
  const theme = useTheme();
  if (provider === "casuro") {
    return (
      <View style={[styles.slot, { width: size, height: size }]}>
        <EditionMark size={size} />
      </View>
    );
  }
  const logo = PROVIDER_LOGOS[provider];
  if (!logo) {
    return (
      <View style={[styles.slot, { width: size, height: size, borderRadius: size / 4, backgroundColor: theme.ink }]}>
        <Text style={[styles.initials, { color: theme.onInk, fontSize: size * 0.42 }]}>
          {providerName(provider).slice(0, 2).toUpperCase()}
        </Text>
      </View>
    );
  }
  const drawn = opticalSize(provider, size);
  return (
    <View style={[styles.slot, { width: size, height: size }]}>
      <Image
        accessibilityIgnoresInvertColors
        source={logo}
        style={{ width: drawn, height: drawn, ...(MONO_PROVIDERS.has(provider) ? { tintColor: theme.ink } : {}) }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  slot: { alignItems: "center", justifyContent: "center" },
  initials: { fontFamily: font.semibold },
});
