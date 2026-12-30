import { sendEmailWithResend } from "./main";

/** One plain email to each address: what happened, and one link. A failed send is logged, never thrown. */
export async function sendEach(to: string[], mail: { subject: string; paragraphs: string[]; link: string; cta: string }): Promise<void> {
  for (const address of to) {
    try {
      await sendEmailWithResend({
        to: address,
        subject: mail.subject,
        text: `${mail.paragraphs.join("\n\n")}\n\n${mail.cta}: ${mail.link}`,
        html: `${mail.paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join("")}<p><a href="${mail.link}">${escapeHtml(mail.cta)}</a></p>`,
      });
    } catch (err) {
      console.error("[email] could not email somebody", err);
    }
  }
}

const escapeHtml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
