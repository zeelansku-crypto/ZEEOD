/**
 * Email Service (Nodemailer SMTP)
 * Supports Hostinger SMTP or any standard SMTP server.
 * Gracefully logs when SMTP_USER is not configured (dev mode).
 */
const nodemailer = require('nodemailer');

let transporter = null;

function getTransporter() {
  if (transporter) return transporter;
  const host = String(process.env.SMTP_HOST || '').trim();
  const user = String(process.env.SMTP_USER || '').trim();
  let pass = String(process.env.SMTP_PASS || '').trim();

  if (!host || !user || !pass) {
    return null;
  }

  // Strip spaces if a 16-char Gmail App Password was pasted with spaces (e.g. "abcd efgh ijkl mnop")
  if (/gmail\.com$/i.test(host) && /^[a-z0-9]{4}(\s+[a-z0-9]{4}){3}$/i.test(pass)) {
    pass = pass.replace(/\s+/g, '');
  }

  const port = Number(String(process.env.SMTP_PORT || '465').trim());
  const secure =
    process.env.SMTP_SECURE !== undefined && String(process.env.SMTP_SECURE).trim() !== ''
      ? String(process.env.SMTP_SECURE).trim().toLowerCase() === 'true'
      : port === 465;

  transporter = nodemailer.createTransport({
    host,
    port,
    secure,
    auth: {
      user,
      pass
    }
  });
  return transporter;
}

async function sendEmail({ to, subject, text, html }) {
  const tx = getTransporter();
  if (!tx) {
    console.log(`[Email - SMTP Not Configured] To: ${to} | Subject: ${subject}`);
    return { sent: false, simulated: true };
  }
  const user = String(process.env.SMTP_USER || '').trim();
  const from = String(process.env.SMTP_FROM || '').trim() || `"SKU Examination Branch" <${user}>`;
  const info = await tx.sendMail({
    from,
    to,
    subject,
    text,
    html
  });
  return { sent: true, messageId: info.messageId };
}

module.exports = { sendEmail };
