/** The only place that creates the real connection. Tests pass a double with these two functions instead. */
import { downloadMediaMessage, makeWASocket } from 'baileys';

export const PACKAGE = {
  createSocket: (config) => makeWASocket(config),
  /** Stream with the already decrypted content of a media file. The package only downloads from WhatsApp's own addresses. */
  downloadMedia: (msg, { logger, requestAgain }) => downloadMediaMessage(msg, 'stream', {}, { logger, reuploadRequest: requestAgain }),
};
