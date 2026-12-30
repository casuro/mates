import { Monitor, Moon, Sun } from "../icons";
import { Button, Segments } from "../kit";
import { attempt, complain, setTheme, useRemembered, type Theme } from "../lib";
import { NotificationsRow } from "../notifications/NotificationsRow";
import { useAppState } from "../panes";
import { isEnded } from "../cloud";
import { SignInHere } from "../panels/ended";
import { PersonPicture } from "./cloud";
import { DeleteAccount } from "./DeleteAccount";
import { StartAtLogin, TextSizeRow } from "./ThisApp";
import { Updates } from "./Updates";
import { Voice } from "./Voice";
import { Page, Row, Section, Select, Value } from "./kit";

/** What the window itself keeps (lib.ts, `remember`), and who is signed in. */
export default function General() {
  const state = useAppState(), { account } = state.cloud, ended = isEnded(state), theme = (useRemembered("theme") as Theme | null) ?? "system";
  return (
    <Page title="General">
      <Section>
        <Row label="Theme">
          <Segments label="Theme" value={theme} onChange={setTheme} options={[{ id: "system", label: "System", icon: <Monitor size={14} /> }, { id: "light", label: "Light", icon: <Sun size={14} /> }, { id: "dark", label: "Dark", icon: <Moon size={14} /> }]} />
        </Row>
        <NotificationsRow />
        <StartAtLogin />
        <TextSizeRow />
        <Updates />
      </Section>
      <Voice />
      {account && (
        <Section title="Account">
          <Row icon={<PersonPicture person={{ name: account.name || account.email, picture: account.picture }} size={28} />} label={account.name || account.email} value={account.name ? account.email : undefined}>
            {ended ? (!state.cloud.server?.own || state.cloud.server.browser) && <SignInHere /> : <Button kind="quiet" small onClick={() => void attempt(window.api.signOut?.() ?? Promise.resolve())}>Sign out</Button>}
          </Row>
          <Row label={state.cloud.server?.own ? "Server" : "Organization"}>
            {account.workspaces.length > 1 && !ended
              ? <Select label="Organization" value={account.workspaceId} options={account.workspaces.map((w) => ({ id: w.id, label: w.name }))} onChange={(id) => void window.api.openWorkspace?.(id).catch(complain)} />
              : <Value>{account.workspace}</Value>}
          </Row>
        </Section>
      )}
      {account && !ended && !state.cloud.server?.own && <DeleteAccount />}
    </Page>
  );
}
