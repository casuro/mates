"use client";

import { useState, type ReactNode } from "react";
import { notFound, useRouter } from "next/navigation";
import { Buildings, ChartBar, ChartLineUp, Cube, DeviceMobile, Key, Lightning, PlugsConnected, Robot, SignIn, Users } from "@phosphor-icons/react/ssr";
import { SettingsPage } from "@/components/settings/kit";
import { canTest } from "@/components/team/provider-form";
import { IphonePanel, Joined } from "@/components/team/iphone-app";
import { MacSignIn, MacSignInEnd } from "@/components/team/mac-sign-in-screen";
import { MembersPanel } from "@/components/team/members-panel";
import { AccountScreen, InvitePeopleScreen, OneTimePasswordScreen, ServerNameScreen, TeamSignInScreen } from "@/components/team/setup-screens";
import { SignInPanel } from "@/components/team/sign-in-panel";
import { TeamSignIn } from "@/components/team/team-sign-in-screen";
import type { ProviderDraft, ProviderTest, SignInWay, TeamInvite, TeamPerson } from "@/components/team/types";
import { Sidebar, SidebarContent, SidebarGroup, SidebarGroupContent, SidebarGroupLabel, SidebarHeader, SidebarInset, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarProvider } from "@/components/ui/sidebar";

const RETURN = "https://mates.acme.com/api/session/return";
const BLANK: ProviderDraft = { kind: "google", name: "", where: "", clientId: "", secret: "" };
const GOOGLE: ProviderDraft = { ...BLANK, clientId: "482910375521-acme.apps.googleusercontent.com" };
const PEOPLE: TeamPerson[] = [
  { id: "1", name: "Nora Lind", email: "nora@acme.com", role: "admin", you: true },
  { id: "2", name: "Tomás Rivera", email: "tomas@acme.com", role: "admin" },
  { id: "3", name: "Priya Nair", email: "priya@acme.com", role: "member" },
  { id: "4", name: "Jonas Weber", email: "jonas@acme.com", role: "member" },
  { id: "5", name: "", email: "mei@acme.com", role: "member", invited: true },
];
const INVITES: TeamInvite[] = [
  { id: "priya", email: "priya@acme.com", role: "member" },
  { id: "tomas", email: "tomas@acme.com", role: "admin" },
];
const linkOf = (id: string) => `https://mates.acme.com/join/${encodeURIComponent(id)}`;

/** The form as an admin leaves it, and a test that passes after a moment. */
function useProvider(first: ProviderDraft, begin: ProviderTest = { state: "idle" }) {
  const [draft, setDraft] = useState(first);
  const [test, setTest] = useState(begin);
  return {
    draft,
    onDraft: (next: ProviderDraft) => {
      setDraft(next);
      setTest({ state: "idle" });
    },
    test,
    onTest: () => {
      setTest({ state: "testing" });
      setTimeout(() => setTest({ state: "passed", as: "nora@acme.com" }), 1200);
    },
  };
}

function Choice({ way: first, provider }: { way: SignInWay; provider: ReturnType<typeof useProvider> }) {
  const go = useRouter();
  const [way, setWay] = useState(first);
  const next = () => go.push("/dev/team-signin/invite");
  return <TeamSignInScreen way={way} onWay={setWay} {...provider} returnAddress={RETURN} onContinue={next} onLater={next} />;
}
const ChoosePassword = () => <Choice way="password" provider={useProvider(BLANK)} />;
const ChooseProvider = () => <Choice way="provider" provider={useProvider({ ...GOOGLE, secret: "stand-in" }, { state: "passed", as: "nora@acme.com" })} />;
const ChooseOther = () => (
  <Choice
    way="provider"
    provider={useProvider({ kind: "oidc", name: "Acme ID", where: "https://id.acme.com", clientId: "mates", secret: "stand-in" }, { state: "failed", why: "The provider refused the client secret." })}
  />
);

function Invite({ first }: { first: TeamInvite[] }) {
  const [invites, setInvites] = useState(first);
  return (
    <InvitePeopleScreen
      invites={invites}
      linkOf={({ id }) => linkOf(id)}
      onInvite={(email, role) => setInvites((was) => [{ id: email, email, role }, ...was])}
      onRemove={({ id }) => setInvites((was) => was.filter((one) => one.id !== id))}
      onDone={() => {}}
    />
  );
}

function Members() {
  const [people, setPeople] = useState(PEOPLE);
  return (
    <SettingsFrame page="Members">
      <MembersPanel
        people={people}
        linkOf={linkOf}
        passwords
        onInvite={(email, role) => setPeople((was) => [...was, { id: email, name: "", email, role, invited: true }])}
        onRole={({ id }, role) => setPeople((was) => was.map((one) => (one.id === id ? { ...one, role } : one)))}
        onPasswordLink={() => {}}
        onRemove={({ id }) => setPeople((was) => was.filter((one) => one.id !== id))}
      />
    </SettingsFrame>
  );
}

function SignInSettings() {
  const [saved, setSaved] = useState({ way: "provider" as SignInWay, draft: GOOGLE, domain: "acme.com" });
  const [way, setWay] = useState(saved.way);
  const [domain, setDomain] = useState(saved.domain);
  const provider = useProvider(saved.draft);
  const other = provider.draft !== saved.draft || way !== saved.way;
  const untried = way === "provider" && other && provider.test.state !== "passed";
  return (
    <SettingsFrame page="Sign-in">
      <SignInPanel
        way={way}
        onWay={setWay}
        {...provider}
        returnAddress={RETURN}
        secretSaved={provider.draft.kind === saved.draft.kind && canTest(provider.draft, true)}
        domain={domain}
        onDomain={setDomain}
        save={!other && domain === saved.domain ? "none" : untried ? "untried" : "ready"}
        onSave={() => setSaved({ way, draft: provider.draft, domain })}
      />
    </SettingsFrame>
  );
}

const NAV = [
  { label: "Acme", pages: [["Usage", ChartLineUp], ["Models", Cube], ["Skills", Lightning], ["Agents", PlugsConnected], ["iPhone app", DeviceMobile]] },
  { label: "Admin", pages: [["Server", Buildings], ["Members", Users], ["Sign-in", SignIn], ["Mates", Robot], ["Org usage", ChartBar], ["API keys", Key]] },
] as const;

/** Settings as it stands around a page, without the app behind it. */
function SettingsFrame({ page, children }: { page: "Members" | "Sign-in" | "iPhone app"; children: ReactNode }) {
  const go = useRouter();
  const at = { Members: "/dev/team-signin/members", "Sign-in": "/dev/team-signin/settings", "iPhone app": "/dev/team-signin/iphone" } as Record<string, string>;
  return (
    <SidebarProvider style={{ "--sidebar-width": "228px" } as React.CSSProperties}>
      <Sidebar collapsible="offcanvas">
        <SidebarHeader className="h-12 shrink-0 justify-center px-3.5 py-0">
          <div className="font-display text-[19px] leading-none font-medium tracking-[-0.01em] text-foreground">Settings</div>
        </SidebarHeader>
        <SidebarContent>
          {NAV.map(({ label, pages }) => (
            <SidebarGroup key={label} className="py-1.5">
              <SidebarGroupLabel className="h-7 text-[12px] font-normal text-casuro-dark/50">{label}</SidebarGroupLabel>
              <SidebarGroupContent>
                <SidebarMenu className="gap-0.5">
                  {pages.map(([title, Icon]) => (
                    <SidebarMenuItem key={title}>
                      <SidebarMenuButton isActive={title === page} onClick={() => at[title] && go.push(at[title])} className="h-8 cursor-pointer text-[13px] font-normal text-casuro-dark data-[active=true]:font-medium">
                        <Icon className="size-4" weight="light" />
                        <span>{title}</span>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  ))}
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          ))}
        </SidebarContent>
      </Sidebar>
      <SidebarInset>
        {/* The bell of the real page asks the server; here there is none. */}
        <SettingsPage title={page}>{children}</SettingsPage>
      </SidebarInset>
    </SidebarProvider>
  );
}

function Start({ at }: { at: "once" | "account" | "server" }) {
  const go = useRouter();
  const to = (screen: string) => () => go.push(`/dev/team-signin/${screen}`);
  if (at === "once") return <OneTimePasswordScreen onSubmit={to("account")} />;
  if (at === "account") return <AccountScreen onSubmit={to("server")} />;
  return <ServerNameScreen onSubmit={to("way")} />;
}

const SCREENS: Record<string, () => ReactNode> = {
  mac: () => <MacSignIn name="Nora Lind" onAllow={() => {}} onOther={() => {}} />,
  "mac-iphone": () => <MacSignIn name="Nora Lind" iphone onAllow={() => {}} onOther={() => {}} />,
  "mac-end": () => <MacSignInEnd ok />,
  once: () => <Start at="once" />,
  account: () => <Start at="account" />,
  server: () => <Start at="server" />,
  way: () => <ChoosePassword />,
  "way-provider": () => <ChooseProvider />,
  "way-other": () => <ChooseOther />,
  invite: () => <Invite first={[]} />,
  invited: () => <Invite first={INVITES} />,
  members: () => <Members />,
  settings: () => <SignInSettings />,
  "sign-in": () => <TeamSignIn server="Acme" onPassword={() => {}} />,
  "sign-in-provider": () => <TeamSignIn server="Acme" provider={{ kind: "google", name: "" }} onProvider={() => {}} onPassword={() => {}} />,
  join: () => <AccountScreen title="Join Acme" email="priya@acme.com" onSubmit={() => {}} />,
  joined: () => <Joined address="https://mates.acme.com" onDone={() => {}} />,
  iphone: () => (
    <SettingsFrame page="iPhone app">
      <IphonePanel address="https://mates.acme.com" />
    </SettingsFrame>
  ),
  "iphone-http": () => (
    <SettingsFrame page="iPhone app">
      <IphonePanel address={null} />
    </SettingsFrame>
  ),
};

export function TeamSignInPreview({ screen }: { screen: string }) {
  const draw = SCREENS[screen];
  if (!draw) notFound();
  return draw();
}
