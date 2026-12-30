import { readFile } from "node:fs/promises";
import path from "node:path";
import { ImageResponse } from "next/og";
import { picturePath, type ReleaseNote } from "@/lib/mac-release-notes";

export const SHARE_SIZE = { width: 1200, height: 630 };

/** The picture a link to a version unfurls with: its title, and its own picture running off the corner. Drawn at build time, in fixed colours. */
export async function sharePicture(note: ReleaseNote, heading: string) {
  const picture = picturePath(note);
  const src = picture && `data:image/png;base64,${(await readFile(path.join(process.cwd(), "public", picture))).toString("base64")}`;
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", background: "#10121a", color: "#ffffff", padding: 72, position: "relative", overflow: "hidden" }}>
        <div style={{ display: "flex", flexDirection: "column", justifyContent: "center", width: src ? 470 : 1000 }}>
          <div style={{ display: "flex", fontSize: 28, color: "#7ecbd9" }}>{heading}</div>
          <div style={{ display: "flex", marginTop: 20, fontSize: src ? 60 : 84, lineHeight: 1.1, letterSpacing: "-0.02em" }}>{note.title}</div>
        </div>
        {/* eslint-disable-next-line @next/next/no-img-element -- drawn into a picture, not onto a page */}
        {src && <img src={src} alt="" width={992} height={558} style={{ position: "absolute", left: 600, top: 72, borderRadius: 16 }} />}
      </div>
    ),
    SHARE_SIZE,
  );
}
