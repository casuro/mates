"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { LessonEditor } from "@/components/lessons/lesson-editor";
import { begun } from "@/components/lessons/writing";
import { LibraryAddMenu } from "@/components/library/library-add";
import { LibraryList } from "@/components/library/library-list";
import { LibraryFrame } from "@/components/library/library-page";
import { LibraryPanelHeader } from "@/components/library/library-sidebar-panel";
import type { LibraryItem } from "@/components/library/use-library";
import { Sidebar, SidebarContent, SidebarGroup, SidebarGroupContent, SidebarInset, SidebarProvider } from "@/components/ui/sidebar";

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
const LESSON = "/dev/library/lesson";
const MADE: [LibraryItem["kind"], string, number, string?][] = [
  ["lesson", "Make a checklist in Notes", 4 * MINUTE],
  ["app", "Team lunch orders", 2 * HOUR, "Live"],
  ["app", "Invoices", 5 * HOUR, "Draft"],
  ["lesson", "Share a calendar with the whole family, and choose who may change it", 2 * DAY],
  ["app", "Reading list", 3 * DAY, "Paused"],
  ["lesson", "Record your screen", 12 * DAY],
];
const TEXT = {
  title: "Make a checklist in Notes",
  description: "Your first list with boxes to tick.",
  body: `1. Open the Notes app

   It is done when a window of the Notes app is in front.
2. Make a new note

   The button is a square with a pencil. It is done when an empty note is open, with the cursor in it.
3. Type a title for your list, then press **Return**
4. Turn on a checklist and add two things to it

   The button is a round tick with lines beside it.`,
};
const wait = () => new Promise<number>((done) => setTimeout(() => done(Date.now()), 300));

export function LibraryPreview({ screen }: { screen: "list" | "lesson" | "markdown" | "new" }) {
  const go = useRouter();
  const [items] = useState(() => MADE.map(([kind, name, old, state], i): LibraryItem => ({ id: String(i), kind, name, state, href: i ? `/dev/library/list#${i}` : LESSON, at: Date.now() - old })));
  const [writing, setWriting] = useState(() => begun(screen === "new" ? undefined : { ...TEXT, updatedAt: 1, ...(screen === "markdown" ? { body: `${TEXT.body}\n\n| Key | Does |\n|---|---|\n| Return | The next line |` } : {}) }));
  const [shared, setShared] = useState(true);
  const add = <LibraryAddMenu apps onApp={() => {}} onLesson={() => go.push("/dev/library/new")} onPlaybooks={() => {}} />;
  return (
    <SidebarProvider style={{ "--sidebar-width": "228px" } as React.CSSProperties}>
      <Sidebar collapsible="offcanvas">
        <LibraryPanelHeader>{add}</LibraryPanelHeader>
        <SidebarContent>
          <SidebarGroup className="px-1.5 py-1">
            <SidebarGroupContent>
              <LibraryList items={items} pathname={screen === "lesson" ? LESSON : ""} />
            </SidebarGroupContent>
          </SidebarGroup>
        </SidebarContent>
      </Sidebar>
      <SidebarInset className="min-w-0">
        {screen === "list" ? (
          <LibraryFrame add={add}>
            <LibraryList items={items} pathname="" />
          </LibraryFrame>
        ) : (
          <LessonEditor
            lessonKey={screen === "new" ? null : "stand-in"}
            writing={writing}
            onChange={setWriting}
            onSave={wait}
            onShare={
              screen !== "new"
                ? async () => {
                    const updatedAt = await wait();
                    setShared(true);
                    return { link: "https://mates.acme.com/lesson/stand-in", updatedAt };
                  }
                : undefined
            }
            onStopSharing={shared ? async () => setShared(false) : undefined}
            onRemove={screen !== "new" ? async () => go.push("/dev/library/list") : undefined}
          />
        )}
      </SidebarInset>
    </SidebarProvider>
  );
}
