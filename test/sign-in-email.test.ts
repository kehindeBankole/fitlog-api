import { describe, expect, it } from "vitest";
import { signInEmail } from "../src/lib/sign-in-email";

describe("sign-in email", () => {
  const email = signInEmail("550792");

  it("puts the code in the subject, the text and the HTML", () => {
    expect(email.subject).toBe("550792 is your Fitlog code");
    expect(email.text).toContain("550792");
    expect(email.text).toContain("expires in 10 minutes");
    expect(email.html).toContain(">550792</td>");
  });

  it("starts the preheader with the code, so inbox previews show it", () => {
    const preheader = /<div style="display:none[^>]*>([^<]*)</.exec(email.html)?.[1];
    expect(preheader).toMatch(/^550792 is your Fitlog sign-in code/);
  });

  it("uses the editorial serif stack, dark-mode hints and a 480 px column", () => {
    expect(email.html).toContain("Didot, 'Bodoni 72', 'Bodoni MT', 'Playfair Display', Georgia");
    expect(email.html).toContain('name="color-scheme" content="light dark"');
    expect(email.html).toContain("prefers-color-scheme: dark");
    expect(email.html).toContain("max-width:480px");
    expect(email.html).toContain("you can ignore this email");
  });

  it("refuses anything but 6 digits, because the code is not escaped", () => {
    expect(() => signInEmail("<b>12</b>")).toThrow();
    expect(() => signInEmail("12345")).toThrow();
  });
});
