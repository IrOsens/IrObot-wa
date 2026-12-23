// Numbers about one chat for the Web UI: how busy it was per day and hour, who wrote the most and
// what kinds of messages it held. Pure: the caller reads the messages and says who is who.
const WIB_OFFSET_MS = 7 * 3_600_000;
const wib = (ts) => new Date(ts + WIB_OFFSET_MS);
const dayKey = (ts) => wib(ts).toISOString().slice(0, 10);

export const STAT_KINDS = ['text', 'image', 'video', 'gif', 'audio', 'voice', 'sticker', 'document', 'location', 'contact', 'poll'];

// messages: oldest-first (or any order) store messages; people: createPeople() of src/chatAssistant.js.
// maxDays caps the per-day series (the busiest part of a long range is the newest).
export function computeChatStats(messages, { people, maxDays = 31 } = {}) {
  const hours = Array(24).fill(0);
  const days = new Map();
  const kinds = {};
  const senders = new Map();
  let fromMe = 0;
  let edited = 0;
  let deleted = 0;
  let first = Infinity;
  let last = -Infinity;
  for (const message of messages) {
    first = Math.min(first, message.ts);
    last = Math.max(last, message.ts);
    hours[wib(message.ts).getUTCHours()] += 1;
    const day = dayKey(message.ts);
    days.set(day, (days.get(day) || 0) + 1);
    const kind = STAT_KINDS.includes(message.kind) ? message.kind : message.kind ? 'other' : 'text';
    kinds[kind] = (kinds[kind] || 0) + 1;
    if (message.fromMe) fromMe += 1;
    if (message.edited) edited += 1;
    if (message.deleted) deleted += 1;
    const who = people ? people.of(message) : message.fromMe ? 'Saya' : message.pushName || 'Tidak dikenal';
    const entry = senders.get(who) || { label: who, count: 0, media: 0 };
    entry.count += 1;
    if (kind !== 'text') entry.media += 1;
    senders.set(who, entry);
  }
  // A continuous run of days, so a quiet day shows as a zero instead of vanishing.
  const perDay = [];
  if (days.size) {
    const sortedDays = [...days.keys()].sort();
    const end = Date.parse(`${sortedDays.at(-1)}T00:00:00Z`);
    const start = Math.max(Date.parse(`${sortedDays[0]}T00:00:00Z`), end - (maxDays - 1) * 86_400_000);
    for (let at = start; at <= end; at += 86_400_000) {
      const key = new Date(at).toISOString().slice(0, 10);
      perDay.push({ day: key, count: days.get(key) || 0 });
    }
  }
  const busiestHour = hours.some(Boolean) ? hours.indexOf(Math.max(...hours)) : null;
  return {
    total: messages.length,
    fromMe,
    edited,
    deleted,
    first: Number.isFinite(first) ? first : null,
    last: Number.isFinite(last) ? last : null,
    busiestHour,
    hours,
    perDay,
    kinds,
    topSenders: [...senders.values()].sort((a, b) => b.count - a.count).slice(0, 8)
  };
}
