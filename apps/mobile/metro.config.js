// https://docs.expo.dev/guides/customizing-metro/
const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

// The folders outside this app that its bundle reads, all pure code the web
// app shares. From apps/web/src/lib: the chat rules (mate-chat/README.md), what
// it says to the Mac app (phone-link/README.md) and the rules of a project's
// board (board-view.ts, project-board.ts). From apps/web/convex/billing: how
// credits are written (creditUnit.ts, the one file read there). They import
// nothing at run time but each other, so nothing else has to be reachable.
config.watchFolders = [
  ...(config.watchFolders ?? []),
  path.resolve(__dirname, '../web/src/lib'),
  path.resolve(__dirname, '../web/convex/billing'),
];

module.exports = config;
