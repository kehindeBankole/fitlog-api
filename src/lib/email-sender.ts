/**
 * Where sign-in emails go. Development logs them (and the API returns the code), so the simulator
 * flow needs no email setup. Production sends through the Cloudflare Email Service binding.
 */
import { isDevelopment } from "./auth";

export type OutgoingEmail = { to: string; subject: string; text: string; html: string };

export interface EmailSender {
  /** Throws if the message could not be handed to the provider. */
  send(email: OutgoingEmail): Promise<void>;
  /** True when the code may be returned in API responses (development only). */
  readonly revealsCodes: boolean;
}

export const consoleEmailSender: EmailSender = {
  revealsCodes: true,
  async send(email) {
    console.log(JSON.stringify({ msg: "dev email (not sent)", to: email.to, subject: email.subject, text: email.text }));
  },
};

/** Cloudflare Email Service: the `send_email` binding named EMAIL, from the EMAIL_FROM address. */
export function cloudflareEmailSender(binding: SendEmail, from: string): EmailSender {
  return {
    revealsCodes: false,
    async send(email) {
      await binding.send({ from, to: email.to, subject: email.subject, text: email.text, html: email.html });
    },
  };
}

/** The sender for this environment, or null when production email is not set up yet. */
export function emailSender(env: Env): EmailSender | null {
  if (isDevelopment(env)) return consoleEmailSender;
  if (env.EMAIL && env.EMAIL_FROM) return cloudflareEmailSender(env.EMAIL, env.EMAIL_FROM);
  return null;
}
