import { writeFile } from 'node:fs/promises';
import webPush from 'web-push';

async function main() {
  const keys = webPush.generateVAPIDKeys();
  await writeFile('.env.webpush', `WEB_PUSH_PUBLIC_KEY=${keys.publicKey}\nWEB_PUSH_PRIVATE_KEY=${keys.privateKey}\nWEB_PUSH_SUBJECT=mailto:REPLACE_WITH_COLLEGE_SUPPORT_EMAIL\n`, { flag: 'wx', mode: 0o600 });
  console.log('Created .env.webpush. Keep it private, set the support email, and merge its values into the backend environment. Do not regenerate existing keys.');
}
main().catch(() => { console.error('Could not create .env.webpush. Check permissions or whether it already exists.'); process.exitCode = 1; });
