import { newKeyPair } from "./pass.mjs";

export function keySettings() {
  const shenzhen = newKeyPair();
  const us = newKeyPair();
  return {
    shenzhen: { LINGQITU_PASS_SIGNING_KEY: shenzhen.privateKey, LINGQITU_USAGE_VERIFY_KEY: us.publicKey },
    us: { LINGQITU_PASS_VERIFY_KEY: shenzhen.publicKey, LINGQITU_USAGE_SIGNING_KEY: us.privateKey },
  };
}

if (process.argv[1] && process.argv[1].endsWith("keys.mjs")) {
  const settings = keySettings();
  for (const [host, rows] of Object.entries(settings)) {
    process.stdout.write(`# ${host}\n`);
    for (const [name, value] of Object.entries(rows)) process.stdout.write(`${name}=${value}\n`);
  }
}
