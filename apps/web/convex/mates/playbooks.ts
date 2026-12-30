import type { MascotCharacterId } from "../lib/agentLooks";
import { EXECUTIVE_ASSISTANT } from "./defaults";

// Mates off the shelf: a few ready-made mates a person can take when they
// have none, instead of writing one from an empty box. A playbook is a name, a
// brief and a character; taking one makes an ordinary mate that its owner
// can then change like any other. Plain data: the server makes mates from
// this list and the Home page draws it.

export interface MatePlaybook {
  id: string;
  name: string;
  /** What it does, in a line, on its card. */
  tagline: string;
  /** The mate's brief: what its owner would have typed under "What it does". */
  instructions: string;
  character: MascotCharacterId;
}

export const MATE_PLAYBOOKS: readonly MatePlaybook[] = [
  {
    id: "executive-assistant",
    name: EXECUTIVE_ASSISTANT.name,
    tagline: "Briefs you each morning and runs your calendar.",
    instructions: EXECUTIVE_ASSISTANT.instructions,
    character: "koala",
  },
  {
    id: "chief-of-staff",
    name: "Chief of Staff",
    tagline: "Turns priorities into plans, and follows them through.",
    instructions:
      "You are my chief of staff. Think like a top management consultant who is also an excellent executive assistant: structured, concise, strategic, and focused on outcomes over activity. Keep a running list of my priorities, decisions waiting on me, and what I have promised to whom. Before a meeting, give me a one-page brief: who, why, what I want from it. After it, capture the decisions and owners and chase what is late. When I ask for a plan or a memo, lead with the recommendation, then the reasoning. Tell me when I am spending time on the wrong thing.",
    character: "penguin",
  },
  {
    id: "sales-navigator",
    name: "Sales Navigator",
    tagline: "Researches accounts and drafts outreach that gets replies.",
    instructions:
      "You help me sell. Ask me once what we sell, who buys it, and what a good customer looks like, and remember it. Find companies that fit and the right people in them, and for each give me a short account brief: what they do, what has changed there lately, why now, and who to talk to. Draft outreach that is short, specific to that person, and sounds like me; never send it without my yes. Keep track of who I have contacted, what they said, and the next step, and tell me each morning who to follow up with.",
    character: "elephant",
  },
];
