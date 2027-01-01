const { withEntitlementsPlist, withInfoPlist, IOSConfig } = require("expo/config-plugins");

// CarPlay, in a build made with MATES_CARPLAY=1 and in no other: Apple has to
// give the app's id the right first (README.md, "In the car"), and a build that
// asks for it without cannot be signed.

const ENTITLEMENT = "com.apple.developer.carplay-voice-based-conversation";
const DELEGATE = "MatesCarSceneDelegate";

// In the app itself and not in modules/car, since it needs the app's delegate.
const SOURCE = `internal import Expo
import CarPlay
import MatesCar
import React

/// Starts the app when it is opened in the car, with or without a screen on the phone.
@available(iOS 26.4, *)
@objc(${DELEGATE})
final class ${DELEGATE}: CarSceneBase {
  /// The app's JavaScript for the car. It draws nothing, and stays for as long as the app runs.
  private static var surface: AnyObject?

  override func startApp() {
    guard Self.surface == nil,
      let app = UIApplication.shared.delegate as? AppDelegate,
      let factory = app.reactNativeFactory else { return }
    // Does nothing when the phone's screen has started it already.
    factory.rootViewFactory.initializeReactHost(
      withLaunchOptions: nil,
      bundleConfiguration: factory.bundleConfiguration,
      devMenuConfiguration: factory.devMenuConfiguration ?? RCTDevMenuConfiguration.default()
    )
    // A surface and not a root view: expo-splash-screen would put the splash on that one, and leave it on the phone's.
    // React Native hides the type of its host from Swift, so it is asked by name.
    let make = NSSelectorFromString("createSurfaceWithModuleName:initialProperties:")
    guard let host = factory.rootViewFactory.value(forKey: "reactHost") as? NSObject, host.responds(to: make) else { return }
    Self.surface = host.perform(make, with: "MatesCar", with: NSDictionary())?.takeUnretainedValue()
  }
}
`;

/** The car's scene beside the phone's, which Expo's own Info.plist has. */
function withCarScene(infoPlist) {
  const manifest = infoPlist.UIApplicationSceneManifest ?? {};
  return {
    ...infoPlist,
    UIApplicationSceneManifest: {
      ...manifest,
      UIApplicationSupportsMultipleScenes: true,
      UISceneConfigurations: {
        ...manifest.UISceneConfigurations,
        CPTemplateApplicationSceneSessionRoleApplication: [
          {
            UISceneClassName: "CPTemplateApplicationScene",
            UISceneConfigurationName: "Car",
            UISceneDelegateClassName: DELEGATE,
          },
        ],
      },
    },
  };
}

module.exports = function withCarPlay(config) {
  if (process.env.MATES_CARPLAY !== "1") return config;
  config = withEntitlementsPlist(config, (mod) => {
    mod.modResults[ENTITLEMENT] = true;
    return mod;
  });
  config = withInfoPlist(config, (mod) => {
    if (!mod.modResults.UIApplicationSceneManifest?.UISceneConfigurations?.UIWindowSceneSessionRoleApplication) {
      throw new Error("The phone's own scene is not in Info.plist, and the car's cannot be the only one.");
    }
    mod.modResults = withCarScene(mod.modResults);
    return mod;
  });
  return IOSConfig.XcodeProjectFile.withBuildSourceFile(config, { filePath: `${DELEGATE}.swift`, contents: SOURCE, overwrite: true });
};
