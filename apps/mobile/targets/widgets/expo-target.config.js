// The widgets for the Home Screen, the Lock Screen and CarPlay (MatesWidgets.swift).
// Added to the Xcode project by @bacons/apple-targets at prebuild, and signed
// as the app's own id with .widgets after it.
//
// The app and its extensions share the widgets' snapshot through an App Group
// named after the app's id. It is typed in one place, `ios.entitlements` in
// app.json, and has to change there with `ios.bundleIdentifier`: the app and
// the extensions work its name out from the id they run under.
const GROUPS = "com.apple.security.application-groups";
const faces = ["penguin", "koala", "elephant", "red-panda"];

/** @type {import('@bacons/apple-targets/app.plugin').ConfigFunction} */
module.exports = (config) => {
  const group = `group.${config.ios.bundleIdentifier}`;
  // Said here, since nothing else would: the widgets would only stay empty.
  if (!config.ios.entitlements?.[GROUPS]?.includes(group)) {
    throw new Error(`app.json: ios.entitlements["${GROUPS}"] has to be ["${group}"], after ios.bundleIdentifier.`);
  }
  return {
    type: "widget",
    name: "MatesWidgets",
    displayName: "Mates",
    bundleIdentifier: ".widgets",
    // Widgets a person can set up with App Intents, and backgrounds iOS can take away, came with it.
    deploymentTarget: "17.0",
    entitlements: { [GROUPS]: [group] },
    colors: {
      $accent: "#009262",
      $widgetBackground: { light: "#ffffff", dark: "#252525" },
      needs: "#feb300",
      working: "#009262",
    },
    // Small ones of their own (scripts/bake-widget-faces.ts): a widget may use about 30 MB in all.
    images: Object.fromEntries(faces.map((face) => [face, { "3x": `../../assets/characters/widget/${face}.png` }])),
  };
};
