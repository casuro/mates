// The notification service extension (NotificationService.swift): iOS runs
// it on each push before showing it, which is where a mate's notification
// gets the mate's face. Added to the Xcode project by @bacons/apple-targets
// at prebuild, and signed as the app's own id with .notifications after it.
//
// It also tells the widgets what a push says (WidgetNews.swift), through the
// App Group the app shares with them (targets/widgets/expo-target.config.js).
const GROUPS = "com.apple.security.application-groups";

/** @type {import('@bacons/apple-targets/app.plugin').ConfigFunction} */
module.exports = (config) => ({
  type: "notification-service",
  name: "CasuroNotifications",
  bundleIdentifier: ".notifications",
  deploymentTarget: "16.4",
  frameworks: ["Intents", "WidgetKit"],
  entitlements: { [GROUPS]: [`group.${config.ios.bundleIdentifier}`] },
});
