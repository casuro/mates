"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import { api } from "../../../convex/_generated/api";
import { joinLink, newPasswordLink } from "./addresses";
import type { TeamRole } from "./types";
import { refusalOf } from "./use-provider";

/** Who is on this server, for an admin, and what an admin may do about it. */
export function usePeople() {
  const people = useQuery(api.team.people.list);
  const invite = useMutation(api.team.people.invite);
  const setRole = useMutation(api.team.people.setRole);
  const passwordLink = useMutation(api.team.people.newPasswordLink);
  const remove = useMutation(api.team.people.remove);
  const [error, setError] = useState<string>();
  const refuse = (why: unknown) => void toast.error(refusalOf(why));
  return {
    loading: people === undefined,
    people: people ?? [],
    /** What was wrong with the last invitation. */
    error,
    /** The link of an invitation, by its id. */
    linkOf: (id: string) => {
      const token = people?.find((person) => person.id === id)?.token;
      return token ? joinLink(token) : "";
    },
    invite: (email: string, role: TeamRole) => {
      setError(undefined);
      void invite({ email, role }).catch((why: unknown) => setError(refusalOf(why)));
    },
    setRole: (id: string, role: TeamRole) => void setRole({ id, role }).catch(refuse),
    remove: (id: string) => void remove({ id }).catch(refuse),
    copyPasswordLink: (id: string) => {
      const text = passwordLink({ id }).then(({ token }) => new Blob([newPasswordLink(token)], { type: "text/plain" }));
      // Written with the promise: Safari copies only what a click itself started.
      void navigator.clipboard.write([new ClipboardItem({ "text/plain": text })]).then(() => toast.success("Link copied"), refuse);
    },
  };
}
