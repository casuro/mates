# lib/mate-chat

The parts of a mate's chat that are rules, not views: how a conversation is
projected into messages, how edits and retries fold, the small facts every
chat states the same way. Any app that shows the chat reads these files, so
no two chats drift apart.

Each app is standalone and resolves packages from its own `node_modules`,
which is what the rule below protects. A file here:

- imports nothing at run time except another file in this folder (`./x`);
- may import types from a package (`import type ... from "@flue/react"`),
  which are erased at build;
- never imports through `@/` or `../`: the alias means a different folder
  in each app, and a relative path out of here leads into web-only code.

`tests/mate-chat-shared.test.mjs` fails when a file breaks this.
