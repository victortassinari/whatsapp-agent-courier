/** The only place that creates the real connection, and that opens an image. Tests pass a double with these two functions instead. */
import { downloadMediaMessage, makeWASocket } from 'baileys';

export const PACKAGE = {
  createSocket: (config) => makeWASocket(config),
  /** Stream with the already decrypted content of a media file. The package only downloads from WhatsApp's own addresses. */
  downloadMedia: (msg, { logger, requestAgain }) => downloadMediaMessage(msg, 'stream', {}, { logger, reuploadRequest: requestAgain }),
};

/**
 * A photo as WhatsApp takes it for a group: a square JPEG, cut in the middle, upright. Throws if it is not an image. The library only opens when
 * somebody asks for this, so the courier starts without it.
 */
export async function groupPicture(file) {
  const { default: sharp } = await import('sharp');
  return sharp(file).rotate().resize(640, 640).flatten({ background: '#ffffff' }).jpeg({ quality: 90 }).toBuffer();
}

/** A picture small enough to go inside a message of Teams, as JPEG. */
export async function smallPicture(file) {
  const { default: sharp } = await import('sharp');
  let data;
  for (const [side, quality] of [[1024, 80], [1024, 60], [800, 60], [640, 50]]) {
    data = await sharp(file).rotate().resize({ width: side, height: side, fit: 'inside', withoutEnlargement: true }).flatten({ background: '#ffffff' }).jpeg({ quality }).toBuffer();
    if (data.length <= 180_000) break;
  }
  return data;
}
