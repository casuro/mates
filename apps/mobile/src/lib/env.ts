import { connection } from "./connection";
import { CLOUD } from "./env-cloud";

// Where the place the phone is connected to answers (connection.ts): asked
// each time, since it changes while the app runs. Empty without one, and on
// a Mac, which has neither.

const place = () => {
  const now = connection();
  return now?.kind === "server" ? now : now?.kind === "cloud" ? CLOUD : null;
};

export const env = {
  /** The web app, without a slash at the end. */
  get appUrl(): string {
    return place()?.appUrl ?? "";
  },
  get convexUrl(): string {
    return place()?.convexUrl ?? "";
  },
};
