// The notification service extension (NotificationService.swift): iOS runs
// it on each push before showing it, which is where a mate's notification
// gets the mate's face. Added to the Xcode project by @bacons/apple-targets
// at prebuild, and signed as the app's own id with .notifications after it.
/** @type {import('@bacons/apple-targets/app.plugin').Config} */
module.exports = {
  type: "notification-service",
  name: "CasuroNotifications",
  bundleIdentifier: ".notifications",
  deploymentTarget: "16.4",
  frameworks: ["Intents"],
};
