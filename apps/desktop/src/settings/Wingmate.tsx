import { attempt } from "../lib";
import { ModelPicker } from "../ModelPicker";
import { useAppState } from "../panes";
import type { AgentModels, State, WingmateText } from "../types";
import { KeptSwitch, Page, Row, Section, Select, selectClass } from "./kit";

/** Without what it has no use for: how hard a model thinks, and Fast. */
const plain = (of: AgentModels): AgentModels => ({ ...of, models: of.models.map((m) => ({ ...m, efforts: [], fast: undefined })) });

const SIZES: { id: WingmateText["size"]; label: string }[] = [{ id: "small", label: "Small" }, { id: "medium", label: "Medium" }, { id: "large", label: "Large" }];
const STAYS: { id: `${WingmateText["stay"]}`; label: string }[] = [{ id: "10", label: "10 seconds" }, { id: "30", label: "30 seconds" }, { id: "0", label: "Until the next one" }];

export default function Wingmate() {
  const state = useAppState(), now = state.wingmate;
  if (!now) return null; // Settings leaves the page
  const { cloud, agentModels: { claude, codex } } = state;
  const its: State = { ...state, agentModels: { claude: plain(claude), codex: plain(codex) }, cloud: { ...cloud, models: now.models.map((m) => ({ ...m, provider: m.id.split("/")[0] })) } };
  return (
    <Page title="Wingmate">
      <Section>
        <Row label="Model">
          <ModelPicker value={{ on: now.on === "casuro" ? "cloud" : now.on, model: now.model }} host="dynamic" state={its} field ready className={selectClass}
            onChange={({ on, model }) => attempt(window.api.mac!.choose(on === "cloud" ? "casuro" : on, model))} />
        </Row>
        <Row label="Autopilot"><KeptSwitch label="Autopilot" on={now.autopilot} onSave={window.api.mac!.setAutopilot} /></Row>
        <Row label="Text size"><Select label="Text size" value={now.text.size} options={SIZES} onSave={(size) => window.api.mac!.setText({ size })} /></Row>
        <Row label="Answers stay"><Select label="Answers stay" value={`${now.text.stay}`} options={STAYS} onSave={(stay) => window.api.mac!.setText({ stay: Number(stay) as WingmateText["stay"] })} /></Row>
      </Section>
    </Page>
  );
}
