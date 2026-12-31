/** Translates a WhatsApp message into what the courier understands. No network or disk: it only looks at the structure, never at what the text says. */
import { getContentType, jidNormalizedUser, normalizeMessageContent, proto } from 'baileys';

const { StubType } = proto.WebMessageInfo;
const ProtocolType = proto.Message.ProtocolMessage.Type;

/** Internal WhatsApp notices, which are nobody's words. The album parent only announces: each photo arrives in its own message. */
const IGNORED = ['protocolMessage', 'reactionMessage', 'encReactionMessage', 'pollUpdateMessage', 'keepInChatMessage', 'pinInChatMessage', 'albumMessage',
  'secretEncryptedMessage', 'encEventResponseMessage', 'encCommentMessage'];

/** Wrappers an original message can travel in: disappearing, view once, document with caption, album photo. */
const WRAPPERS = ['ephemeralMessage', 'viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension', 'documentWithCaptionMessage', 'associatedChildMessage'];
/** What an original message can carry. The group key and the device data travel along without saying anything. */
const ORIGINALS = ['conversation', 'extendedTextMessage', 'imageMessage', 'videoMessage', 'ptvMessage', 'audioMessage', 'stickerMessage', 'documentMessage',
  'locationMessage', 'liveLocationMessage', 'contactMessage', 'contactsArrayMessage', 'pollCreationMessage', 'pollCreationMessageV2', 'pollCreationMessageV3', 'eventMessage'];
const COMPANIONS = ['messageContextInfo', 'senderKeyDistributionMessage'];

/** A name for what arrives without one. The extension comes from the declared type, and only these. */
const EXTENSIONS = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'video/mp4': 'mp4', 'video/3gpp': '3gp', 'video/quicktime': 'mov',
  'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/aac': 'aac', 'audio/wav': 'wav', 'application/pdf': 'pdf',
};
const MEDIA = {
  imageMessage: ['photo', 'jpg'], videoMessage: ['video', 'mp4'], ptvMessage: ['video', 'mp4'], audioMessage: ['audio', 'ogg'],
  stickerMessage: ['sticker', 'webp'], documentMessage: ['document', 'bin'],
};

/** A protobuf number, which may come as a 64-bit object. */
const integer = (n) => (n === null || n === undefined ? null : Number(n));

/**
 * Unwraps only what is known. `content`: what is left; `type`: its name, or null if there is more than one; `replaced`: it went through an
 * edit. A replacement is not unwrapped: the caller decides what to do with it.
 */
function unwrap(raw) {
  let content = raw;
  for (let i = 0; ; i++) {
    const types = Object.keys(content ?? {}).filter((k) => content[k] !== null && content[k] !== undefined && !COMPANIONS.includes(k));
    const replaced = types.includes('editedMessage');
    if (types.length !== 1 || replaced || i === 5 || !WRAPPERS.includes(types[0])) return { type: types.length === 1 ? types[0] : null, content, replaced };
    content = content[types[0]].message;
  }
}

/** The file a content carries, or null. */
function mediaOf(c, type) {
  const [name, extension] = MEDIA[type] ?? [];
  if (!name) return null;
  const body = c[type];
  return {
    name: (type === 'documentMessage' && (body.fileName || body.title)) || `${name}.${EXTENSIONS[body.mimetype?.split(';')[0].trim()] ?? extension}`,
    size: integer(body.fileLength),
    content: c,
  };
}

/** The message being answered, as the app of whoever answers copied it: nothing in it is proven. `mine`: it says it is ours. */
function quotedOf({ stanzaId: id, participant, quotedMessage }, textOf, me) {
  const c = quotedMessage ? normalizeMessageContent(quotedMessage) : null;
  const type = getContentType(c);
  return {
    id, text: c ? textOf(c) : '', author: participant ?? null, mine: !!participant && me.includes(jidNormalizedUser(participant)),
    mentions: (c?.[type]?.contextInfo?.mentionedJid ?? []).map((j) => jidNormalizedUser(j)), media: type ? mediaOf(c, type) : null,
  };
}

function readContent(content, me) {
  const c = normalizeMessageContent(content);
  const type = getContentType(c);
  if (!type || IGNORED.includes(type)) return null;
  const contexts = Object.values(c).map((x) => x?.contextInfo).filter(Boolean);
  const quoted = contexts.find((x) => x.stanzaId);
  const textOf = (m) => {
    const n = normalizeMessageContent(m);
    const t = getContentType(n);
    return String(t === 'conversation' ? n.conversation : n?.[t]?.text ?? n?.[t]?.caption ?? '');
  };
  const mentions = [...new Set(contexts.flatMap((x) => x.mentionedJid ?? []).map((j) => jidNormalizedUser(j)))];
  return {
    text: textOf(c).trim(),
    quoted: quoted ? quotedOf(quoted, textOf, me) : null,
    forwarded: contexts.some((x) => x.isForwarded || x.forwardingScore > 0),
    // The text carries only `@<number>` for each of these: whoever delivers it swaps the number for an alias.
    mentions,
    mentionsMe: mentions.some((j) => me.includes(j)),
    media: mediaOf(c, type),
  };
}

/**
 * Returns null for what is nobody's words, or `{ type, ... }`:
 * - `message`: text, quoted, forwarded, mentions, mentionsMe, media, `tampered` and `replaced`.
 * - `edit`: the same, with `target`, the id of the edited message. - `deleted`: `target`. - `gone`: deleted before being read. - `undecrypted`: did not open.
 *
 * `tampered`: there is no way to claim the content belongs to whoever signs the message, so it goes without authority. While it holds events
 * back, the package merges an edit into the original message only by conversation and id, without checking who it came from, and one person's
 * text would come out under another's name. The result carries `editedMessage` on the outside, and whoever edits chooses everything inside it,
 * even a `protocolMessage` that edits or deletes. So the only thing not tampered with is what is on the list of known shapes: original content,
 * in the usual wrappers, and an edit or deletion with nothing around it. `replaced`: there is an `editedMessage`, that is, it is an edit.
 * @param {string[]} me our account's addresses, without the device
 */
export function translate(msg, me = []) {
  const raw = msg.message;
  const writtenAt = integer(msg.messageTimestamp) * 1000 || null;
  if (!raw) {
    if (msg.messageStubType === StubType.CIPHERTEXT) return { type: 'undecrypted', writtenAt };
    return msg.messageStubType === StubType.REVOKE ? { type: 'gone', writtenAt } : null;
  }
  const outer = unwrap(raw);
  const p = normalizeMessageContent(raw)?.protocolMessage;
  const nothingAround = outer.type === 'protocolMessage';
  if (p?.type === ProtocolType.REVOKE && nothingAround) return p.key?.id ? { type: 'deleted', target: p.key.id, writtenAt } : null;
  if (p?.type === ProtocolType.MESSAGE_EDIT) {
    const m = p.key?.id ? readContent(p.editedMessage, me) : null;
    if (m) return { type: 'edit', target: p.key.id, writtenAt, tampered: !nothingAround || !ORIGINALS.includes(unwrap(p.editedMessage).type), replaced: true, ...m, media: null };
    if (!outer.replaced) return null;
  }
  const m = readContent(raw, me);
  if (m) return { type: 'message', writtenAt, tampered: !ORIGINALS.includes(outer.type), replaced: outer.replaced, ...m };
  // Replaced by something that is nobody's words: the original was lost in the merge. The reader needs to know there was a message there.
  return outer.replaced
    ? { type: 'message', writtenAt, tampered: true, replaced: true, text: '', quoted: null, forwarded: false, mentions: [], mentionsMe: false, media: null } : null;
}
