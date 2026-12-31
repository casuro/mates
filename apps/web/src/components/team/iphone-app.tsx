"use client";

import { useEffect } from "react";
import { QRCodeSVG } from "qrcode.react";
import { Button } from "@/components/ui/button";
import { QUIET_BUTTON, SettingsCard, SettingsNote, SettingsRow } from "@/components/settings/kit";
import { APP_STORE_URL, serverLink } from "@/lib/owner-sign-in/iphone";
import { LATER, TeamFrame } from "./team-frame";
import { CopyButton } from "./fields";

// Getting to the iPhone app with this server's address filled in: a code for
// the phone's camera where there is a mouse, a button where there is a finger.

const ON_A_COMPUTER = "pointer-coarse:hidden";
const ON_A_PHONE = "hidden pointer-coarse:flex";

function ServerCode({ address }: { address: string }) {
  return (
    // White in the dark too: a camera reads dark on light.
    <div className={`w-fit rounded-2xl border border-casuro-dark/10 bg-white p-3 ${ON_A_COMPUTER}`}>
      <QRCodeSVG value={serverLink(address)} size={160} fgColor="#1A1A1A" bgColor="#FFFFFF" level="M" marginSize={0} title="Opens this server in the iPhone app" />
    </div>
  );
}

/** Settings > iPhone app. `address`: where the app finds this server, or null when it has no https address. */
export function IphonePanel({ address }: { address: string | null }) {
  if (!address) {
    return <SettingsNote>The iPhone app connects only to an address that starts with https://, and this server has none. Whoever runs it can add one.</SettingsNote>;
  }
  return (
    <SettingsCard>
      <SettingsRow title="Get the app">
        <Button asChild variant="outline" className={QUIET_BUTTON}>
          <a href={APP_STORE_URL} target="_blank" rel="noreferrer">
            App Store
          </a>
        </Button>
      </SettingsRow>
      <SettingsRow
        stacked
        title="Connect it to this server"
        description={
          <>
            <span className={ON_A_COMPUTER}>With the app on your iPhone, point its camera at this code.</span>
            <span className={ON_A_PHONE}>With the app on this iPhone, press the button.</span>
          </>
        }
      >
        <ServerCode address={address} />
        <Button asChild variant="casuroDark" className={`h-9 rounded-lg px-3.5 text-[13px] ${ON_A_PHONE}`}>
          <a href={serverLink(address)}>Open in the iPhone app</a>
        </Button>
      </SettingsRow>
      <SettingsRow title="Or type the address in the app" description={<span className="break-all">{address}</span>}>
        <CopyButton text={address} />
      </SettingsRow>
    </SettingsCard>
  );
}

/** Where taking up an invitation ends: here in the browser, or on in the iPhone app. */
export function Joined({ address, onDone }: { address: string | null; onDone: () => void }) {
  // Nothing to offer: straight in.
  useEffect(() => {
    if (!address) onDone();
  }, [address, onDone]);
  if (!address) return null;
  return (
    <TeamFrame title="You are in">
      <div className="flex w-full flex-col items-center gap-3">
        <ServerCode address={address} />
        <p className={`text-center text-[14px] leading-5 text-casuro-dark/60 ${ON_A_COMPUTER}`}>
          There is an iPhone app too. Get it from the{" "}
          <a href={APP_STORE_URL} target="_blank" rel="noreferrer" className="underline underline-offset-2">
            App Store
          </a>
          , then point the camera at this code.
        </p>
        <Button type="button" variant="casuroDark" onClick={onDone} className={`w-full rounded-lg ${ON_A_COMPUTER}`}>
          Continue here
        </Button>
        <div className={`w-full flex-col gap-1 ${ON_A_PHONE}`}>
          <Button asChild variant="casuroDark" className="w-full rounded-lg">
            <a href={serverLink(address)}>Open in the iPhone app</a>
          </Button>
          <Button asChild variant="outline" className="w-full rounded-lg shadow-none">
            <a href={APP_STORE_URL}>Get it from the App Store</a>
          </Button>
          <button type="button" onClick={onDone} className={LATER}>
            Continue here
          </button>
        </div>
      </div>
    </TeamFrame>
  );
}
