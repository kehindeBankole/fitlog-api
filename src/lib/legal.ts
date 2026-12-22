/**
 * Privacy policy and terms of use, served as GET /privacy and GET /terms.
 *
 * Every fact here describes what this code and the iOS app actually do. Numbers come from the
 * constants that enforce them, so the text can't drift from the behaviour. When you change what
 * Fitlog collects, change this file in the same commit, and the App Privacy answers in
 * the App Store privacy answers.
 *
 * Placeholders in [square brackets] are for the owner to fill in before publishing.
 * Not legal advice: have it reviewed for the countries you launch in.
 */
import { HIDE_THRESHOLD } from "../routes/reports";
import { CODE_TTL_MS } from "./email-codes";
import { SESSION_TTL_SECONDS } from "./session";
import { SANS, SERIF } from "./sign-in-email";
import { GET_URL_TTL_SECONDS } from "./storage";
import { UNATTACHED_MIN_AGE_MS } from "./sweep";

/** Shows a "draft" notice on both pages. Set to false once the owner approves the text. */
export const LEGAL_DRAFT = true;
export const LAST_UPDATED = "[date]";

const minutes = (ms: number) => ms / 60_000;
const hours = (ms: number) => ms / 3_600_000;
const days = (s: number) => s / 86_400;

/** Placeholder the owner must replace, highlighted so it can't be missed. */
const fill = (label: string) => `<mark>[${label}]</mark>`;

const CONTACT = fill("contact email");

function page(title: string, body: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${title} · Fitlog</title>
<style>
  :root { color-scheme: light dark; --fg: #000; --bg: #fff; --muted: #6e6e73; --rule: #e5e5ea; }
  @media (prefers-color-scheme: dark) { :root { --fg: #fff; --bg: #000; --muted: #8e8e93; --rule: #3a3a3c; } }
  html { -webkit-text-size-adjust: 100%; }
  body { margin: 0; background: var(--bg); color: var(--fg); font: 17px/1.6 ${SANS}; }
  main { max-width: 640px; margin: 0 auto; padding: 56px 24px 80px; }
  .wordmark { font-family: ${SERIF}; font-style: italic; font-size: 44px; line-height: 1; letter-spacing: -0.5px; text-align: center; margin: 0 0 40px; }
  h1 { font-family: ${SERIF}; font-weight: 400; font-size: 34px; line-height: 1.15; margin: 0 0 8px; }
  h2 { font-family: ${SERIF}; font-weight: 400; font-size: 24px; line-height: 1.2; margin: 44px 0 12px; padding-top: 24px; border-top: 1px solid var(--rule); }
  h3 { font-size: 17px; margin: 24px 0 6px; }
  p, ul { margin: 0 0 14px; }
  ul { padding-left: 22px; }
  li { margin: 0 0 6px; }
  .muted { color: var(--muted); font-size: 15px; }
  .draft { border: 1px solid var(--fg); padding: 12px 16px; margin: 0 0 32px; font-size: 15px; }
  mark { background: #ffe066; color: #000; padding: 0 2px; }
  a { color: inherit; }
  footer { margin-top: 56px; padding-top: 24px; border-top: 1px solid var(--rule); }
</style>
</head>
<body>
<main>
<p class="wordmark">fitlog</p>
${LEGAL_DRAFT ? `<p class="draft"><strong>Draft.</strong> This text is waiting for review and is not in effect yet.</p>` : ""}
<h1>${title}</h1>
<p class="muted">Last updated: ${LAST_UPDATED.startsWith("[") ? fill(LAST_UPDATED.slice(1, -1)) : LAST_UPDATED}</p>
${body}
<footer class="muted"><a href="/privacy">Privacy policy</a> · <a href="/terms">Terms of use</a> · Questions: ${CONTACT}</footer>
</main>
</body>
</html>`;
}

export function privacyPolicyHtml(): string {
  return page(
    "Privacy policy",
    `
<p>Fitlog is an outfit diary. You photograph what you wear, Fitlog keeps it in a closet, and you can choose to share outfits with other people on Fitlog. This page says exactly what Fitlog collects, why, who else handles it, how long it is kept, and how to delete it.</p>
<p>The short version: Fitlog collects only what it needs to run your account. It has no ads, no analytics or tracking tools, and it never sells or shares your data for advertising.</p>

<h2>What Fitlog collects</h2>
<h3>Your account</h3>
<ul>
  <li><strong>Email address</strong>, if you sign in with email. It is used to send your sign-in codes and to find your account. Other people never see it.</li>
  <li><strong>Username</strong>, which you choose, and an optional <strong>display name</strong>, which can be your real name or anything else. Other people on Fitlog can see both.</li>
  <li><strong>Profile photo</strong>, if you add one. Other people on Fitlog can see it.</li>
  <li><strong>Sign in with Apple</strong>, if you use it: Apple gives Fitlog an identifier for your account. Fitlog does not store the email Apple shares, and keeps a token from Apple only so that it can tell Apple when you delete your account.</li>
</ul>

<h3>What you log</h3>
<ul>
  <li><strong>Outfit photos</strong>, the cut-out of you that Fitlog makes from them, and photos of clothing items.</li>
  <li><strong>Details you add</strong>: the date, an activity, a note, item names, categories, colours and brands.</li>
  <li><strong>Weather</strong>: the temperature and conditions at the time you logged an outfit. See "Location" below.</li>
</ul>
<p>New outfits are private. Only you see them unless you make an outfit public.</p>

<h3>What you do with other people</h3>
<ul>
  <li>Who you follow, your likes, comments and saved outfits, the accounts you block, and any reports you send.</li>
</ul>

<h3>Location</h3>
<p>If you allow it, the app reads your location once when you log an outfit and asks Apple's weather service for the current weather there. Only the temperature and conditions are kept. Your location is not sent to Fitlog's servers and is not stored. You can say no to location access, and Fitlog works the same without weather.</p>

<h3>On your iPhone only</h3>
<ul>
  <li>Cutting the outfit out of the photo and recognising clothing items happen on your iPhone. The photo is not sent anywhere for this.</li>
  <li>Fitlog reads your photo library only for the photos you pick, and saves share cards to it only when you ask.</li>
  <li>Your closet is stored on your iPhone and, when you are signed in, copied to Fitlog's servers so it is safe and available on your other devices.</li>
</ul>

<h3>Technical data</h3>
<p>Like any internet service, Fitlog's servers receive your IP address and basic request details (such as the time and the page or action) when the app connects. They are used to keep the service running and secure, for example to limit how many requests one person or address can make. Fitlog does not store them in its database. Hosting logs that contain them are kept for a few days.</p>

<h2>Who can see what</h2>
<ul>
  <li><strong>Only you</strong>: your email, your private outfits, your items, your saved outfits, the accounts you block and the reports you send.</li>
  <li><strong>People signed in to Fitlog</strong>: your username, display name, profile photo, follower and following counts, your public outfits with their details, and your comments on public outfits.</li>
  <li>Nothing on Fitlog is published on the open web. Photo links that the app receives expire after ${GET_URL_TTL_SECONDS / 3600} hour.</li>
  <li>If you block someone, neither of you sees the other's outfits or comments, and they cannot open your profile.</li>
</ul>

<h2>Reports and moderation</h2>
<p>When you report an outfit, comment or account, Fitlog's moderator receives an email with the reason, your note if you wrote one, your username and the reported content. The person you report is not told who reported them. When ${HIDE_THRESHOLD} different people report the same thing, it is hidden from everyone except its owner until the moderator reviews it.</p>

<h2>Who else handles your data</h2>
<p>Fitlog uses these companies to run the service. They handle your data only to provide their service to Fitlog.</p>
<ul>
  <li><strong>Cloudflare</strong> hosts Fitlog's servers, database and photo storage (located in Western Europe), and sends Fitlog's emails.</li>
  <li><strong>Apple</strong> provides Sign in with Apple, the weather service and the App Store.</li>
  <li>The moderator's <strong>email provider</strong> receives report emails.</li>
</ul>
<p>Fitlog does not sell your data, share it with advertisers or data brokers, or use it to track you across other apps and websites.</p>

<h2>How long Fitlog keeps it</h2>
<ul>
  <li><strong>Your account and everything you logged</strong>: until you delete it, or delete your account.</li>
  <li><strong>Sign-in codes</strong>: stored only in scrambled (hashed) form, they expire after ${minutes(CODE_TTL_MS)} minutes and are deleted within a day.</li>
  <li><strong>Photos that were uploaded but never saved to an outfit, item or profile</strong> (for example after a failed upload): deleted after ${hours(UNATTACHED_MIN_AGE_MS)} hours.</li>
  <li><strong>Sessions</strong>: a sign-in lasts up to ${days(SESSION_TTL_SECONDS)} days. "Sign out of all other devices" ends every other session at once.</li>
  <li><strong>Reports</strong>: kept as a moderation record. They are deleted with the account of the person who sent them. Report emails stay in the moderator's inbox ${fill("how long")}.</li>
  <li><strong>Backups</strong>: the database host keeps automatic backups for up to 30 days, after which deleted data is gone from them too.</li>
</ul>

<h2>Deleting your account</h2>
<p>In the app, open your profile, then Settings, then Delete Account. This deletes, right away and permanently: your account and email, every photo you uploaded, your outfits and items, your follows, likes, comments, saves, blocks and reports, and other people's likes, comments and saves on your outfits. If you used Sign in with Apple, Fitlog also tells Apple to disconnect it. There is no undo.</p>
<p>Photos still on their way to Fitlog when you delete your account are removed by a daily clean-up.</p>

<h2>Your choices and rights</h2>
<ul>
  <li>Change your username, display name and profile photo in the app at any time.</li>
  <li>Make an outfit private, delete an outfit, item or comment, or block an account in the app.</li>
  <li>Turn off location access in iOS Settings.</li>
  <li>For a copy of your data, a correction, or any privacy question, email ${CONTACT}. Depending on where you live, you may have further rights, such as to object or to complain to your data protection authority.</li>
</ul>

<h2>Children</h2>
<p>Fitlog is not for children under ${fill("minimum age, for example 13")}. If you believe a child has an account, email ${CONTACT} and it will be deleted.</p>

<h2>Changes</h2>
<p>If this policy changes in a way that matters, the app will tell you before the change takes effect. The date at the top shows the last update.</p>
`,
  );
}

export function termsHtml(): string {
  return page(
    "Terms of use",
    `
<p>These terms are the agreement between you and ${fill("owner name")} ("Fitlog", "we") for using the Fitlog app and service. By creating an account you accept them. The <a href="/privacy">privacy policy</a> explains how your data is handled.</p>

<h2>Your account</h2>
<ul>
  <li>You must be at least ${fill("minimum age, for example 13")} to use Fitlog.</li>
  <li>Keep access to your email or Apple ID safe: whoever can sign in with it can use your account. If you think someone else has access, use "Sign out of all other devices".</li>
  <li>Your username must not pretend to be someone else or be offensive. We may change or remove a username that breaks these terms.</li>
</ul>

<h2>Your content</h2>
<ul>
  <li>Your photos, outfits, notes and comments stay yours.</li>
  <li>You give Fitlog permission to store, process (for example to make cut-outs and smaller copies) and show your content as the app needs to work: to you, and to other people when you make it public or comment. This permission ends when you delete the content or your account, except for backups kept for up to 30 days.</li>
  <li>Only post photos you have the right to post. Get permission before posting photos of other people.</li>
</ul>

<h2>Rules</h2>
<p>Do not use Fitlog to post or send:</p>
<ul>
  <li>nudity or sexual content, or anything sexual involving minors;</li>
  <li>harassment, bullying, threats, or hate against people for who they are;</li>
  <li>violence, or content that encourages self-harm;</li>
  <li>spam, scams, or content that breaks the law or someone else's rights.</li>
</ul>
<p>Do not try to break, overload or get around the limits of the service, access other people's accounts, or collect other people's data from it.</p>

<h2>Reports, blocking and removal</h2>
<p>You can report content and block accounts in the app. Reported content may be hidden automatically while we review it. We may remove content, or suspend or delete an account, that breaks these terms or the law. If you think we got it wrong, email ${CONTACT}.</p>

<h2>The service</h2>
<ul>
  <li>Fitlog is provided as it is. We work to keep it running and your data safe, but we cannot promise it will always be available or free of errors. Keep your own copies of photos that matter to you.</li>
  <li>Weather, cut-outs and item suggestions are made automatically and may be wrong.</li>
  <li>We may change or stop features. If we close the service, we will tell you in advance where we can.</li>
  <li>To the extent the law allows, we are not liable for indirect losses or for losing content. Nothing in these terms limits rights you have under consumer law.</li>
</ul>

<h2>Ending</h2>
<p>You can stop using Fitlog and delete your account at any time in the app. We may end your access if you break these terms seriously or repeatedly.</p>

<h2>Changes and law</h2>
<p>If these terms change in a way that matters, the app will tell you before the change takes effect. These terms are governed by the law of ${fill("country")}.</p>

<h2>Apple</h2>
<p>These terms are between you and Fitlog, not Apple. Apple is not responsible for the app or its content and has no duty to support it. Apple and its subsidiaries are third-party beneficiaries of these terms and may enforce them against you. Your use of the app must also follow the App Store's terms.</p>
`,
  );
}
