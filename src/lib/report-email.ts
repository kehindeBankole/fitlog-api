/**
 * The email the moderator gets for each new report. Same editorial look as the sign-in email
 * (src/lib/sign-in-email.ts). It has no links: everything needed to act is in the text,
 * including the exact admin unhide call when the target was hidden.
 *
 * Every user-written string (handles are safe, but names, notes, comments and captions are not)
 * goes through `escape` before it reaches the HTML.
 */
import { SANS, SERIF } from "./sign-in-email";

export type ReportEmailInput = {
  reportId: string;
  targetType: "outfit" | "comment" | "user";
  targetId: string;
  /** One-line description of what was reported, e.g. the comment text or the outfit's note. User-written. */
  targetSummary: string;
  ownerHandle: string;
  reporterHandle: string;
  reason: string;
  note: string | null;
  /** Distinct unreviewed reporters for this target, including this one. */
  reporterCount: number;
  /** True when this report made the target hidden. */
  hiddenNow: boolean;
  createdAt: string;
};

export const escape = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const REASON_LABELS: Record<string, string> = {
  spam: "Spam",
  nudity: "Nudity or sexual content",
  harassment: "Harassment or bullying",
  hate: "Hate speech",
  violence: "Violence or threats",
  self_harm: "Self-harm",
  other: "Something else",
};
export const reasonLabel = (reason: string) => REASON_LABELS[reason] ?? reason;

const TYPE_LABELS = { outfit: "Outfit", comment: "Comment", user: "Account" } as const;

export function reportEmail(r: ReportEmailInput): { subject: string; text: string; html: string } {
  const what = TYPE_LABELS[r.targetType];
  const status = r.hiddenNow
    ? `Hidden automatically: ${r.reporterCount} people have reported it.`
    : `${r.reporterCount} ${r.reporterCount === 1 ? "person has" : "people have"} reported it. It hides automatically at 3.`;
  const unhide = `POST /admin/unhide {"targetType":"${r.targetType}","targetId":"${r.targetId}"}`;
  // What to send if it breaks the rules: accounts are suspended, outfits and comments removed.
  const enforce =
    r.targetType === "user"
      ? `POST /admin/suspend {"userId":"${r.targetId}"}`
      : `POST /admin/remove {"targetType":"${r.targetType}","targetId":"${r.targetId}"}`;
  const rows: [string, string][] = [
    ["Reported", `${what} by @${r.ownerHandle}`],
    ["Content", r.targetSummary || "(empty)"],
    ["Reason", reasonLabel(r.reason)],
    ["Note", r.note ?? "(none)"],
    ["Reporter", `@${r.reporterHandle}`],
    ["Status", status],
    ["Target", `${r.targetType} ${r.targetId}`],
    ["Report", `${r.reportId} at ${r.createdAt}`],
  ];

  const text = [
    `New report: ${what.toLowerCase()} by @${r.ownerHandle}`,
    "",
    ...rows.map(([k, v]) => `${k}: ${v}`),
    "",
    r.hiddenNow ? `To restore it after review: ${unhide} with the admin secret.` : "It stays visible unless more people report it.",
    `If it breaks the rules: ${enforce} with the admin secret.`,
  ].join("\n");

  const row = ([k, v]: [string, string]) => `
        <tr>
          <td valign="top" class="muted" style="font-family:${SANS};font-size:11px;letter-spacing:2px;text-transform:uppercase;color:#6e6e73;padding:10px 16px 10px 0;width:96px;">${escape(k)}</td>
          <td valign="top" class="fg" style="font-family:${SERIF};font-size:17px;line-height:1.45;color:#000000;padding:8px 0;word-break:break-word;">${escape(v)}</td>
        </tr>`;

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${escape(`Report: ${what.toLowerCase()} by @${r.ownerHandle}`)}</title>
<style>
  :root { color-scheme: light dark; supported-color-schemes: light dark; }
  body { margin: 0; padding: 0; }
  @media (prefers-color-scheme: dark) {
    .bg { background-color: #000000 !important; }
    .fg { color: #ffffff !important; }
    .muted { color: #8e8e93 !important; }
    .rule { border-color: #3a3a3c !important; }
  }
</style>
</head>
<body class="bg" style="margin:0;padding:0;background-color:#ffffff;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">${escape(`${reasonLabel(r.reason)}: ${what.toLowerCase()} by @${r.ownerHandle}. ${status}`)}</div>
<table role="presentation" class="bg" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#ffffff;">
  <tr>
    <td align="center" style="padding:48px 24px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:480px;">
        <tr>
          <td colspan="2" align="center" class="fg" style="font-family:${SERIF};font-style:italic;font-size:44px;line-height:1;color:#000000;padding-bottom:40px;">fitlog</td>
        </tr>
        <tr><td colspan="2" class="rule" style="border-top:1px solid #000000;font-size:0;line-height:0;">&nbsp;</td></tr>
        <tr>
          <td colspan="2" align="center" class="muted" style="font-family:${SANS};font-size:11px;letter-spacing:3px;text-transform:uppercase;color:#6e6e73;padding-top:32px;">New report</td>
        </tr>
        <tr>
          <td colspan="2" align="center" class="fg" style="font-family:${SERIF};font-size:30px;line-height:1.2;color:#000000;padding:12px 0 28px;">${escape(reasonLabel(r.reason))}</td>
        </tr>${rows.map(row).join("")}
        <tr><td colspan="2" style="padding-top:24px;"></td></tr>
        <tr><td colspan="2" class="rule" style="border-top:1px solid #000000;font-size:0;line-height:0;">&nbsp;</td></tr>
        <tr>
          <td colspan="2" class="muted" style="font-family:${SANS};font-size:12px;line-height:1.6;color:#6e6e73;padding-top:20px;">${
            r.hiddenNow
              ? `To restore it after review, send <span style="font-family:Menlo,Consolas,monospace;">${escape(unhide)}</span> with the admin secret.`
              : "It stays visible unless more people report it."
          }<br>If it breaks the rules, send <span style="font-family:Menlo,Consolas,monospace;">${escape(enforce)}</span> with the admin secret.</td>
        </tr>
      </table>
    </td>
  </tr>
</table>
</body>
</html>`;

  return { subject: `Report: ${reasonLabel(r.reason)}, ${what.toLowerCase()} by @${r.ownerHandle}`, text, html };
}
