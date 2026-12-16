import { DEFAULT_CONNECTION_CONFIG, proto, unpadRandomMax16 } from 'baileys';

// A DM the account's own phone sent reaches linked devices wrapped in a deviceSentMessage. Its
// messageSecret, which a later edit is encrypted with, sits on the wrapper, and Baileys keeps only
// the inner message. Without this, an edit of one's own DM could never be read.
export function keepDeviceSentSecret(plaintext) {
  const outer = proto.Message.decode(unpadRandomMax16(plaintext));
  const inner = outer.deviceSentMessage?.message;
  const secret = outer.messageContextInfo?.messageSecret;
  if (!inner || !secret?.length || inner.messageContextInfo?.messageSecret?.length) return plaintext;
  inner.messageContextInfo = { ...inner.messageContextInfo, messageSecret: secret };
  // Baileys strips the padding again: the last byte says how many bytes of it there are.
  return Buffer.concat([proto.Message.encode(outer).finish(), Buffer.from([1])]);
}

// For makeWASocket({ makeSignalRepository }).
export function makeSignalRepository(...args) {
  const repository = DEFAULT_CONNECTION_CONFIG.makeSignalRepository(...args);
  const decrypt = repository.decryptMessage.bind(repository);
  repository.decryptMessage = async (options) => {
    const plaintext = await decrypt(options);
    try { return keepDeviceSentSecret(plaintext); } catch { return plaintext; }
  };
  return repository;
}
