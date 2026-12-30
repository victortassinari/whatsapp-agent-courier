/** Second secret check, in the courier. The first is in the client; the patterns come from the same file. */
import fs from 'node:fs';

const { patterns } = JSON.parse(fs.readFileSync(new URL('../shared/secrets.json', import.meta.url), 'utf8'));
const RULES = patterns.map((p) => ({ name: p.name, messageOnly: !!p.messageOnly, re: new RegExp(p.regex, p.i ? 'i' : '') }));

/** Checks the verification digits of a CPF, the Brazilian taxpayer number. */
function validCpf(d) {
  if (/^(\d)\1{10}$/.test(d)) return false;
  for (const n of [9, 10]) {
    let sum = 0;
    for (let i = 0; i < n; i++) sum += Number(d[i]) * (n + 1 - i);
    if (((sum * 10) % 11) % 10 !== Number(d[n])) return false;
  }
  return true;
}

/** A web link, up to the first space. One with user and password in the address is not taken as a link: it stays under the rules. */
const LINK = /https?:\/\/(?![^\s/?#]*@)[^\s<>"]+/gi;

/** Returns the kind of secret found (never the value), or null. `file` skips the rules too generic for files.
 *  `noFilter`: the message goes only to the owner, who turned the check off in their own conversation. It is never off in the others.
 *  `allowLinks`: the owner lets web links through, in any conversation. The text around them is still checked. */
export function findSecret(text, { file = false, noFilter = false, allowLinks = false } = {}) {
  if (noFilter) return null;
  // Full-width and invisible characters are no disguise.
  let t = String(text).normalize('NFKC').replace(/[\u200b-\u200f\u2060\ufeff\u00ad]/g, '');
  if (allowLinks && !file) t = t.replace(LINK, '-');
  for (const { name, messageOnly, re } of RULES) if (!(file && messageOnly) && re.test(t)) return name;
  if (/(?<!\d)\d{3}\.\d{3}\.\d{3}-\d{2}(?!\d)/.test(t)) return 'CPF';
  // In a file, 11 loose digits are usually a phone or a code: only the punctuated CPF, checked above, counts there.
  if (file) return null;
  for (const m of t.matchAll(/(?<!\d)\d{3}[. ]?\d{3}[. ]?\d{3}[- ]?\d{2}(?!\d)/g)) {
    if (validCpf(m[0].replace(/\D/g, ''))) return 'CPF';
  }
  return null;
}
