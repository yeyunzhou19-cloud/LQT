import { appendFileSync, chmodSync, existsSync, readFileSync } from "node:fs";
import { newKeyPair } from "./pass.mjs";

const NAMES = {
  shenzhen: { own: "LINGQITU_PASS_SIGNING_KEY", peer: "LINGQITU_PASS_VERIFY_KEY" },
  us: { own: "LINGQITU_USAGE_SIGNING_KEY", peer: "LINGQITU_USAGE_VERIFY_KEY" },
};

/** One host's pair: `own` stays in that host's env file; `peer` is the public half the other host sets. */
export function hostKeys(host) {
  const names = NAMES[host];
  if (!names) throw new Error(`host must be one of: ${Object.keys(NAMES).join(", ")}`);
  const pair = newKeyPair();
  return { own: { [names.own]: pair.privateKey }, peer: { [names.peer]: pair.publicKey } };
}

export function keySettings() {
  const shenzhen = hostKeys("shenzhen");
  const us = hostKeys("us");
  return { shenzhen: { ...shenzhen.own, ...us.peer }, us: { ...us.own, ...shenzhen.peer } };
}

/** Appends the private key to envFile (mode 600) and returns the public line for the other host.
 * The private key is never printed, so it does not land in a terminal log or a chat. */
export function writeHostKey(host, envFile) {
  const ownName = NAMES[host]?.own;
  if (ownName && existsSync(envFile) && new RegExp(`^${ownName}=`, "m").test(readFileSync(envFile, "utf8"))) {
    throw new Error(`${envFile} already has ${ownName}; remove it first to rotate`);
  }
  const { own, peer } = hostKeys(host);
  const [[name, value]] = Object.entries(own);
  appendFileSync(envFile, `${name}=${value}\n`, { mode: 0o600 });
  chmodSync(envFile, 0o600);
  const [[peerName, peerValue]] = Object.entries(peer);
  return `${peerName}=${peerValue}`;
}

if (process.argv[1] && process.argv[1].endsWith("keys.mjs")) {
  const [host, envFile] = process.argv.slice(2);
  if (!NAMES[host] || !envFile) {
    process.stderr.write("usage: node commercial/keys.mjs <shenzhen|us> <env file>\n");
    process.exit(2);
  }
  const line = writeHostKey(host, envFile);
  process.stdout.write(`Private key written to ${envFile}. Set this line on the other host:\n${line}\n`);
}
