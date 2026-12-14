import { readCommandFlags } from './commandFlags.js';
import { UserInputError } from './errors.js';

// One ,ai command for both AI features (,chat is an alias):
//   - ask:  ,ai <text> (or reply to an image/sticker) asks the Ollama model on the main PC.
//   - AFK:  -afk/-dm/-group/-groupmode/-persona/-sticker drive the Codex auto-reply for the owner.
//   - Ollama settings: -on/-off, -model, -ip/-host, -role, -num, -temp, -think/-nothink, -opt, -reset.
// The old ,ai on|off|status|group|persona forms still work.

export const AI_AFK_VALUES = ['afk', 'dm', 'group', 'groupmode', 'persona', 'sticker'];
export const AI_CHAT_VALUES = ['model', 'ip', 'host', 'role', 'num', 'temp', 'opt'];
export const AI_SWITCHES = ['think', 'nothink', 'reset', 'status', 'config', 'on', 'off'];
const GROUP_MODES = ['off', 'mention', 'active'];
const CLEAR_WORDS = ['clear', 'hapus', 'reset', 'kosong'];

function onOff(name, value) {
  const normalized = String(value).trim().toLowerCase();
  if (['on', '1', 'ya', 'true'].includes(normalized)) return true;
  if (['off', '0', 'tidak', 'false'].includes(normalized)) return false;
  throw new UserInputError(`Nilai -${name} harus on atau off.`);
}

function legacy(rawArgs) {
  const raw = String(rawArgs ?? '').trim();
  const [first = '', ...others] = raw.split(/\s+/);
  const word = first.toLowerCase();
  if ((word === 'on' || word === 'off') && !others.length) return { afk: { enabled: word === 'on' } };
  if (word === 'status' && !others.length) return { status: true };
  if (word === 'group' || word === 'grup') {
    const op = (others[0] || '').toLowerCase();
    if (others.length > 1 || (op && op !== 'on' && op !== 'off')) return null;
    return { afk: { group: op ? op === 'on' : null } };
  }
  if (word === 'persona' || word === 'instruksi') {
    const rest = raw.replace(/^\S+\s*/, '');
    const value = rest.replace(/^set\s+/i, '');
    if (CLEAR_WORDS.includes(value.trim().toLowerCase())) return { afk: { persona: '' } };
    return { afk: value.trim() ? { persona: value.trim() } : { showPersona: true } };
  }
  return null;
}

// Returns { afk, chat, text, status }: afk/chat hold only the settings this message changes.
export function parseAiCommand(rawArgs) {
  const old = legacy(rawArgs);
  if (old) return { afk: old.afk || {}, chat: {}, text: '', status: Boolean(old.status), legacy: true };

  const { flags, rest } = readCommandFlags(rawArgs, {
    values: [...AI_AFK_VALUES, ...AI_CHAT_VALUES],
    switches: AI_SWITCHES
  });
  const afk = {};
  if (flags.afk !== undefined) afk.enabled = onOff('afk', flags.afk);
  if (flags.dm !== undefined) afk.dm = onOff('dm', flags.dm);
  if (flags.group !== undefined) afk.group = onOff('group', flags.group);
  if (flags.sticker !== undefined) afk.sticker = onOff('sticker', flags.sticker);
  if (flags.groupmode !== undefined) {
    const mode = flags.groupmode.trim().toLowerCase();
    if (!GROUP_MODES.includes(mode)) throw new UserInputError('Nilai -groupmode: off, mention, atau active.');
    afk.groupMode = mode;
  }
  if (flags.persona !== undefined) {
    afk.persona = CLEAR_WORDS.includes(flags.persona.trim().toLowerCase()) ? '' : flags.persona.trim();
  }
  if (flags.on && flags.off) throw new UserInputError('Pilih salah satu: -on atau -off.');
  if (flags.think && flags.nothink) throw new UserInputError('Pilih salah satu: -think atau -nothink.');

  const chat = {};
  for (const key of [...AI_CHAT_VALUES, 'think', 'nothink', 'reset', 'on', 'off']) {
    if (flags[key] !== undefined) chat[key] = flags[key];
  }
  return { afk, chat, text: rest.trim(), status: Boolean(flags.status || flags.config), legacy: false };
}

export const hasKeys = (value) => Object.keys(value || {}).length > 0;
