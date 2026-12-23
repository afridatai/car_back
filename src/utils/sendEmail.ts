import * as nodemailer from 'nodemailer';

/**
 * Sends email via SMTP (e.g. Brevo SMTP relay).
 * Required env: SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, MAIL_FROM.
 * Throws on missing config or send failure — never swallows errors,
 * so callers can surface a real failure instead of claiming "sent".
 */
let transporter: nodemailer.Transporter | null = null;

function getTransporter(): nodemailer.Transporter {
  const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, MAIL_FROM } = process.env;
  const missing = [
    ['SMTP_HOST', SMTP_HOST],
    ['SMTP_PORT', SMTP_PORT],
    ['SMTP_USER', SMTP_USER],
    ['SMTP_PASS', SMTP_PASS],
    ['MAIL_FROM', MAIL_FROM],
  ]
    .filter(([, v]) => !v)
    .map(([k]) => k);
  if (missing.length) {
    throw new Error(
      `Email is not configured: missing env ${missing.join(', ')}`,
    );
  }
  if (!transporter) {
    const port = Number(SMTP_PORT);
    transporter = nodemailer.createTransport({
      host: SMTP_HOST,
      port,
      secure: port === 465, // 465 = implicit TLS, 587 = STARTTLS
      auth: { user: SMTP_USER, pass: SMTP_PASS },
    });
  }
  return transporter;
}

export async function sendEmail(
  to: string,
  subject: string,
  text: string,
): Promise<void> {
  const from = process.env.MAIL_FROM;
  await getTransporter().sendMail({ from, to, subject, text });
}

export async function sendEmailOtp(to: string, code: string): Promise<void> {
  await sendEmail(
    to,
    'Your Wheellol verification code',
    `Your Wheellol verification code is ${code}. It expires in 10 minutes. Do not share it with anyone.`,
  );
}
