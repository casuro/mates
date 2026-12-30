import { internalAction } from "../_generated/server";
import { flueTarget } from "./routines";

/**
 * Has the agent server keep the paused computers a provider would delete
 * after some days (Flue's machines.renew). Asked once a day, of one server;
 * a day that fails is made up for by the next, long before any is due.
 */
export const renew = internalAction({
  args: {},
  handler: async (): Promise<null> => {
    const target = flueTarget();
    if (!target) return null;
    const res = await fetch(`${target.url}/jobs/renew-machines`, {
      method: "POST",
      headers: target.token ? { Authorization: `Bearer ${target.token}` } : {},
    });
    if (!res.ok) throw new Error(`The agent server did not renew the computers (HTTP ${res.status})`);
    return null;
  },
});
