import { expect, test } from "bun:test";
import { agentModels } from "../apps/web/convex/microApps/builderModel.ts";
import { MODEL_CATALOG } from "../apps/web/convex/lib/ai/catalog.ts";
import { agentNameProblem, withAgent } from "../apps/agents/flue/src/sandboxes/app-project.ts";

// The builder's sub-agents: it creates them itself, each on a model it
// picks from what the organization allows (apps/web/convex/microApps/
// builderModel.ts lists the models; apps/agents/flue keeps the roster).

const real = MODEL_CATALOG.filter((m) => !m.deprecated && !m.router);

test("the builder is offered every allowed model that fits, the strongest first", () => {
  const models = agentModels(real, () => true);
  expect(models.map((m) => m.id).sort()).toEqual(real.map((m) => m.id).sort());
  const rank = { frontier: 0, standard: 1, economy: 2 };
  for (let i = 1; i < models.length; i++) expect(rank[models[i - 1].tier]).toBeLessThanOrEqual(rank[models[i].tier]);
  // The same whatever order they were listed in.
  expect(agentModels([...real].reverse(), () => true)).toEqual(models);
});

test("a model the organization does not allow, the router, or one outside the catalog is not offered", () => {
  const [first, second] = real;
  expect(agentModels([first, second], (id) => id !== first.id).map((m) => m.id)).toEqual([second.id]);
  expect(agentModels(real, () => false)).toEqual([]);
  expect(agentModels(MODEL_CATALOG.filter((m) => m.router), () => true)).toEqual([]);
  expect(agentModels([{ ...first, id: "someone/unknown-model" }], () => true)).toEqual([]);
});

test("a sub-agent's name is one the task tool can carry, and not one already taken", () => {
  expect(agentNameProblem("reviewer")).toBeNull();
  expect(agentNameProblem("seed_writer_2")).toBeNull();
  expect(agentNameProblem("Reviewer")).not.toBeNull();
  expect(agentNameProblem("a")).not.toBeNull();
  expect(agentNameProblem("code reviewer")).not.toBeNull();
  expect(agentNameProblem("helper")).not.toBeNull();
});

test("creating an agent under a name it already has replaces it, and the roster has a limit", () => {
  const agent = (name, model = "a/b") => ({ name, model, label: "B", description: "d", instructions: "i" });
  let roster = withAgent([], agent("reviewer"));
  roster = withAgent(roster, agent("reviewer", "c/d"));
  expect(roster).toEqual([agent("reviewer", "c/d")]);
  for (let i = 0; i < 20; i++) {
    const next = withAgent(roster, agent(`agent_${i}`));
    if (next === null) break;
    roster = next;
  }
  expect(roster.length).toBe(8);
  expect(withAgent(roster, agent("one_more"))).toBeNull();
  // Replacing one still works at the limit.
  expect(withAgent(roster, agent("reviewer", "e/f"))?.length).toBe(8);
});
