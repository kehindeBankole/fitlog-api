/**
 * The sign-in code email. Black and white and editorial, to match the app.
 *
 * Email clients are not browsers. Notes on the choices:
 * - Table layout with inline styles, because Outlook and Gmail ignore most other CSS.
 * - The serif stack starts with fonts Apple devices have (Didot, Bodoni 72). Gmail strips @font-face,
 *   so Playfair Display comes from a <link> only for clients that load it, and Georgia is the fallback.
 * - Dark mode: `color-scheme` meta tags and a `prefers-color-scheme` block for Apple Mail and iOS Mail.
 *   Clients that invert colours by themselves (Gmail, Outlook) get pure black and white, which inverts cleanly.
 * - The code is in the subject so iOS can offer it above the keyboard, and in a hidden preheader
 *   so the inbox preview shows it.
 */

export type SignInEmail = { subject: string; text: string; html: string };

export const SERIF = `Didot, 'Bodoni 72', 'Bodoni MT', 'Playfair Display', Georgia, 'Times New Roman', serif`;
export const SANS = `-apple-system, BlinkMacSystemFont, 'Helvetica Neue', Helvetica, Arial, sans-serif`;

/** `code` must be the 6 digits the server generated; it is not escaped. */
export function signInEmail(code: string): SignInEmail {
  if (!/^\d{6}$/.test(code)) throw new Error("sign-in code must be 6 digits");
  return {
    subject: `${code} is your Fitlog code`,
    text: `${code} is your Fitlog sign-in code.\n\nEnter this code in Fitlog. It expires in 10 minutes.\n\nIf you didn't ask for it, you can ignore this email.`,
    html: html(code),
  };
}

function html(code: string): string {
  // Spaces between digits look good but break copy-paste; letter-spacing does the spacing instead.
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${code} is your Fitlog code</title>
<link href="https://fonts.googleapis.com/css2?family=Playfair+Display:ital,wght@0,400;1,400&amp;display=swap" rel="stylesheet">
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
<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">${code} is your Fitlog sign-in code. It expires in 10 minutes.&#8199;&#65279;&#847;&#8199;&#65279;&#847;&#8199;&#65279;&#847;&#8199;&#65279;&#847;</div>
<table role="presentation" class="bg" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#ffffff;">
  <tr>
    <td align="center" style="padding:48px 24px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:480px;">
        <tr>
          <td align="center" class="fg" style="font-family:${SERIF};font-style:italic;font-size:44px;line-height:1;color:#000000;letter-spacing:-0.5px;padding-bottom:40px;">fitlog</td>
        </tr>
        <tr>
          <td class="rule" style="border-top:1px solid #000000;font-size:0;line-height:0;">&nbsp;</td>
        </tr>
        <tr>
          <td align="center" class="muted" style="font-family:${SANS};font-size:11px;letter-spacing:3px;text-transform:uppercase;color:#6e6e73;padding-top:36px;">Your sign-in code</td>
        </tr>
        <tr>
          <td align="center" class="fg" style="font-family:${SERIF};font-size:52px;line-height:1.1;letter-spacing:14px;color:#000000;padding:20px 0 24px 14px;">${code}</td>
        </tr>
        <tr>
          <td align="center" class="fg" style="font-family:${SERIF};font-size:18px;line-height:1.5;color:#000000;padding-bottom:36px;">Enter this code in Fitlog. It expires in 10&nbsp;minutes.</td>
        </tr>
        <tr>
          <td class="rule" style="border-top:1px solid #000000;font-size:0;line-height:0;">&nbsp;</td>
        </tr>
        <tr>
          <td align="center" class="muted" style="font-family:${SANS};font-size:12px;line-height:1.6;color:#6e6e73;padding-top:20px;">If you didn't ask for this code, you can ignore this email.</td>
        </tr>
      </table>
    </td>
  </tr>
</table>
</body>
</html>`;
}
