import { UserInputError } from './errors.js';

export function commandTokens(input) {
  const pattern = /"((?:[^"\\]|\\.)*)"(?=\s|$)|'((?:[^'\\]|\\.)*)'(?=\s|$)|(\S+)/g;
  return [...String(input ?? '').matchAll(pattern)].map(({ 0: raw, 1: double, 2: single, 3: bare, index: offset }) => ({
    raw,
    value: (double ?? single ?? bare).replace(/\\(["'\\])/g, '$1'),
    quoted: bare === undefined,
    start: offset,
    end: offset + raw.length
  }));
}

export function readCommandFlags(input, {
  values = [], switches = [], legacyEquals = [], aliases = {}, leading = false, strict = false
} = {}) {
  const raw = String(input ?? '');
  const tokens = commandTokens(raw);
  const flags = Object.create(null);
  const removed = [];
  const positional = [];

  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (!token.quoted && token.value === '--') {
      removed.push(token);
      positional.push(...tokens.slice(index + 1).map((item) => ({ ...item, literal: true })));
      break;
    }
    const flag = token.quoted ? null : token.value.match(/^--?([a-z][a-z0-9-]*)$/i);
    const pair = !token.quoted && token.value.match(/^([a-z][a-z0-9-]*)=(.*)$/i);
    const alias = !token.quoted && Object.hasOwn(aliases, token.value.toLowerCase()) && aliases[token.value.toLowerCase()];
    const name = alias || flag?.[1].toLowerCase() || (pair && legacyEquals.includes(pair[1].toLowerCase()) && pair[1].toLowerCase());
    if (!name || (!values.includes(name) && !switches.includes(name))) {
      if (strict && flag) throw new UserInputError(`Opsi tidak dikenal: ${token.value}.`);
      positional.push(token);
      if (leading) {
        positional.push(...tokens.slice(index + 1));
        break;
      }
      continue;
    }
    if (Object.hasOwn(flags, name)) throw new UserInputError(`Opsi -${name} hanya boleh ditulis satu kali.`);
    removed.push(token);
    if (switches.includes(name)) {
      flags[name] = true;
      continue;
    }
    const next = pair ? null : tokens[++index];
    const value = pair ? pair[2] : next?.value;
    if ((!pair && (!next || (!next.quoted && (/^--?(?:[a-z]|$)/i.test(next.value) || /^["']/.test(next.raw))))) || !value?.trim()) {
      throw new UserInputError(`Nilai -${name} wajib diisi. Kutip nilai yang mengandung spasi.`);
    }
    if (next) removed.push(next);
    flags[name] = value;
  }

  let rest = raw;
  for (const { start, end } of removed.reverse()) rest = rest.slice(0, start) + rest.slice(end);
  return { flags, positional, rest: rest.trim() };
}
