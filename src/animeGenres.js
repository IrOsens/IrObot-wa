// Genres of ,waifu. Each safe genre is also a command of its own (,hug = ,waifu hug), so the names
// must stay clear of real commands (checked in test/fun.test.js).

// nekos.best: random GIFs, the last four are pictures.
export const NEKOS_GENRES = new Set([
  'lurk', 'shoot', 'sleep', 'clap', 'shrug', 'stare', 'wave', 'poke', 'confused', 'smile', 'peck', 'wink', 'sip', 'blush',
  'smug', 'tickle', 'yeet', 'think', 'highfive', 'feed', 'wag', 'bite', 'teehee', 'shocked', 'bleh', 'bored', 'nom', 'nya',
  'yawn', 'facepalm', 'cuddle', 'kick', 'happy', 'carry', 'hug', 'kabedon', 'baka', 'bonk', 'pat', 'angry', 'spin', 'shake',
  'run', 'nod', 'nope', 'kiss', 'dance', 'punch', 'handshake', 'slap', 'cry', 'lappillow', 'pout', 'blowkiss', 'handhold',
  'salute', 'thumbsup', 'laugh', 'tableflip', 'neko', 'waifu', 'husbando', 'kitsune'
]);

// purrbot.site: which formats each genre has.
export const PURR_GENRES = {
  sfw: {
    angry: ['gif'], bite: ['gif'], blush: ['gif'], comfy: ['gif'], cry: ['gif'], cuddle: ['gif'], dance: ['gif'], fluff: ['gif'],
    hug: ['gif'], kiss: ['gif'], lay: ['gif'], lick: ['gif'], neko: ['gif', 'img'], kitsune: ['img'], pat: ['gif'], poke: ['gif'],
    pout: ['gif'], slap: ['gif'], smile: ['gif'], tail: ['gif'], tickle: ['gif']
  },
  nsfw: {
    neko: ['gif', 'img'], solo: ['gif'], solo_male: ['gif'], yuri: ['gif'], yaoi: ['gif'], fuck: ['gif'], blowjob: ['gif'],
    cum: ['gif'], anal: ['gif'], pussylick: ['gif'], threesome_fff: ['gif'], threesome_ffm: ['gif'], threesome_mmf: ['gif']
  }
};

export const SFW_GENRES = new Set([...NEKOS_GENRES, ...Object.keys(PURR_GENRES.sfw)].sort());
export const NSFW_GENRES = new Set(Object.keys(PURR_GENRES.nsfw));
