#!/usr/bin/env node
/**
 * Stands in for a card reader until hardware is chosen. Any reader that can make this one HTTP call will work.
 *
 *   node infra/rfid-simulator.mjs --api http://localhost:3000 --school greenfield --key <device key> CARD-0001 CARD-0002
 *
 * Options: --at 2026-12-14T06:40:00Z (tap time, default now). Replaying the same taps is harmless.
 */
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args.splice(i, 2)[1] : fallback;
};
const api = opt('api', 'http://localhost:3000');
const school = opt('school');
const key = opt('key');
const at = opt('at', new Date().toISOString());
if (!school || !key || args.length === 0) {
  console.error('Usage: rfid-simulator.mjs --school <slug> --key <device key> [--api URL] [--at ISO time] CARD...');
  process.exit(1);
}
const res = await fetch(`${api}/devices/taps`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-tenant-slug': school, 'x-device-key': key },
  body: JSON.stringify({ taps: args.map((cardUid) => ({ cardUid, at })) }),
});
console.log(res.status, await res.text());
