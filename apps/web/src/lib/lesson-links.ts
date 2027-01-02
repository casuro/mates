// What opens the Mac app with a lesson (apps/desktop).

/** One somebody shared, by the whole address of its page. */
export const openInMates = (page: string) => `ai.casuro.app://lesson?link=${encodeURIComponent(page)}`;
/** One's own. Only the Mac app can teach it. */
export const startInMates = (key: string) => `ai.casuro.app://lesson?key=${encodeURIComponent(key)}`;
