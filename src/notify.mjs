// Email alerts through your own Gmail account (free): an App Password lets the
// pipeline send mail as you, to you. Settings in .env (or cloud secrets):
//   GMAIL_USER          your Gmail address
//   GMAIL_APP_PASSWORD  a 16-letter App Password (needs 2-Step Verification)
//   ALERT_EMAIL         where alerts go (defaults to GMAIL_USER)

export function emailConfigured() {
  return Boolean(process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD);
}

/** How to retry a skipped slot from wherever this is running. */
export function retryInstructions() {
  if (process.env.RETRY_URL) {
    return `To post a fresh Short right now instead, open this page, click "Run workflow", choose "now" and press the green button:\n${process.env.RETRY_URL}`;
  }
  return 'To post a fresh Short right now instead, run this on the PC:\n  node bin/shorts.mjs run --now';
}

/** The alert for a slot that failed every attempt. Pure, so it can be tested. */
export function slotFailedEmail(config, {slotLabel, nextLabel, attempts}) {
  const lines = [
    `The ${slotLabel} Short for ${config.channel.name} was not posted: all ${attempts.length} attempts failed.`,
    '',
    'What went wrong:',
    ...attempts.map((a, i) => `  ${i + 1}. ${a}`),
    '',
    `It has been skipped. Nothing else needs doing: the next scheduled Short${nextLabel ? ` (${nextLabel})` : ''} will run as normal.`,
    '',
    retryInstructions(),
  ];
  if (process.env.ACTIONS_RUN_URL) lines.push('', `Full log of this run: ${process.env.ACTIONS_RUN_URL}`);
  return {subject: `${config.channel.name}: ${slotLabel} Short skipped after ${attempts.length} tries`, text: lines.join('\n')};
}

export function problemEmail(config, {title, detail}) {
  const lines = [detail];
  if (process.env.ACTIONS_RUN_URL) lines.push('', `Full log of this run: ${process.env.ACTIONS_RUN_URL}`);
  return {subject: `${config.channel.name}: ${title}`, text: lines.join('\n')};
}

/** Sends an alert; never throws (an alert failing must not break a run). */
export async function sendEmail({subject, text}, {log = () => {}} = {}) {
  if (!emailConfigured()) {
    log(`  (email alerts are not set up; would have sent: "${subject}")`);
    return false;
  }
  try {
    const {default: nodemailer} = await import('nodemailer');
    const transport = nodemailer.createTransport({
      host: 'smtp.gmail.com',
      port: 465,
      secure: true,
      auth: {user: process.env.GMAIL_USER, pass: process.env.GMAIL_APP_PASSWORD.replace(/\s+/g, '')},
    });
    await transport.sendMail({
      from: process.env.GMAIL_USER,
      to: process.env.ALERT_EMAIL || process.env.GMAIL_USER,
      subject,
      text,
      signal: AbortSignal.timeout(30_000),
    });
    log(`  alert email sent: "${subject}"`);
    return true;
  } catch (error) {
    log(`  could not send the alert email: ${error.message}`);
    return false;
  }
}
