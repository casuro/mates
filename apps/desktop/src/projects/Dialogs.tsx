import { Confirm } from "../kit";
import { attempt } from "../lib";
import { open, swap, useAppState } from "../panes";
import { askProject, useProjectAsked } from "./data";
import { NewProject } from "./NewProject";
import { listed } from "./order";

const done = () => askProject(null);

/** Once in the window: the dialogs askProject asks for. */
export function ProjectDialogs() {
  const asked = useProjectAsked(), { projects } = useAppState(), api = window.api.projects;
  if (!asked || !projects) return null;
  if (asked.what === "new") return <NewProject open onClose={done} onCreate={async (input) => { const projectId = await api.create(input); done(); if (asked.from) swap(asked.from, { projectId }); else open({ projectId }); }} />;
  const project = projects.find((p) => p._id === asked.projectId);
  if (!project) return null;
  if (asked.what === "rename") return <NewProject open project={project} onClose={done} onCreate={async ({ name }) => { await api.rename(project._id, name); done(); }} />;
  // Its place is taken by the first of the others.
  const next = listed(projects).find((p) => p !== project);
  return <Confirm title={`Archive ${project.name}?`} yes="Archive" onClose={done} onYes={async () => { if (!(await attempt(api.archive(project._id)))) return; done(); if (next) swap(project._id, { projectId: next._id }); }} />;
}
