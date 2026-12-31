// https://docs.expo.dev/guides/customizing-metro/
const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

// The folders outside this app that its bundle reads, all pure code the web
// app shares: the chat rules (apps/web/src/lib/mate-chat/README.md) and
// what it says to the Mac app (apps/web/src/lib/phone-link/README.md) and
// how credits are written (apps/web/convex/billing/creditUnit.ts, the one
// file read there). Their files import nothing at run time but each other, so nothing else has to be reachable.
config.watchFolders = [
  ...(config.watchFolders ?? []),
  path.resolve(__dirname, '../web/src/lib/mate-chat'),
  path.resolve(__dirname, '../web/convex/billing'),
  path.resolve(__dirname, '../web/src/lib/phone-link'),
];

module.exports = config;
