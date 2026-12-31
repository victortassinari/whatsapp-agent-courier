#!/usr/bin/env node
/**
 * Migrates the data folder of the old Portuguese version (`.carteiro-whatsapp` or `.aviso-whatsapp`) to the new folder and contract.
 * This is the only module that knows the old names and shapes. It never deletes or changes the old folder, and refuses to run while an old
 * courier is still alive or was not stopped by its owner. The old login is copied with `-wal` and `-shm`; the pairing digest is generated again.
 * Everything is written to `<new folder>.migrating` and only takes its place when complete: after a crash, running again starts over.
 */
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultDir, paths, readJson, writeJson } from './files.mjs';
import { cleanNumber, numberForFile, sameNumber, numberDigest } from './contacts.mjs';
import { isAlive, processStart } from './lock.mjs';
import { localeFor } from './locales.mjs';

export const LEGACY_FOLDERS = ['.carteiro-whatsapp', '.aviso-whatsapp'];

export function findLegacyDir(home = os.homedir()) {
  const candidates = LEGACY_FOLDERS.map((n) => path.join(home, n));
  return candidates.find((p) => fs.existsSync(path.join(p, 'contatos.json')))
    ?? candidates.find((p) => fs.existsSync(p))
    ?? null;
}

/**
 * A number as the old program understood it, which had no `+`: 10 or 11 digits were Brazilian, and longer ones already had the country. The number
 * stays the same and gains the `+` the new contract asks for. What was not valid is left as it was, and the new courier reports it.
 */
function legacyNumber(raw) {
  const text = String(raw ?? '').trim();
  const n = text.replace(/[\s().+-]/g, '');
  if (text.startsWith('+')) return cleanNumber(text) ? numberForFile(cleanNumber(text)) : raw;
  if (/^[1-9]\d{9,10}$/.test(n)) return numberForFile(`55${n}`);
  return /^[1-9]\d{11,14}$/.test(n) ? numberForFile(n) : raw;
}

/** Windows and WSL do not see each other's processes: from the other side, a lock says nothing about who holds it. */
function fromOtherSide(dir) {
  if (process.platform === 'win32') return dir.startsWith('\\\\');
  if (process.platform !== 'linux' || !/^\/mnt\/[a-z]\//i.test(dir)) return false;
  try { return /microsoft/i.test(fs.readFileSync('/proc/version', 'utf8')); } catch { return false; }
}

function oldCourierAlive(dir) {
  const lock = readJson(path.join(dir, 'trava.json'), null);
  if (!lock || !Number.isInteger(lock.pid) || !isAlive(lock.pid)) return false;
  if (lock.pid === process.pid) return true;
  const start = processStart(lock.pid);
  const created = Number.isFinite(lock.criada) ? lock.criada : 0;
  return start === null || start <= created + 2000;
}

const ALIAS = (a) => (a === 'dono' ? 'owner' : a);
const TYPE = (t) => ({ grupo: 'group', pessoa: 'person' }[t] ?? t);
const PERMISSION = (p) => ({ execucao: 'execute', leitura: 'read' }[p] ?? p);
const ROLE = (r) => ({ dono: 'owner', participante: 'participant' }[r] ?? r);
const AUTHORITY = (a) => ({ dono: 'owner', execucao: 'execute', leitura: 'read' }[a] ?? a);
const REQUEST_TYPE = (t) => ({ aviso: 'notice', pergunta: 'question', arquivo: 'file' }[t] ?? t);
const STATE = (s) => ({
  na_fila: 'queued', enviando: 'sending', enviada: 'sent', juntada: 'merged',
  recusada: 'refused', falhou: 'failed', expirada: 'expired',
}[s] ?? s);
const CONNECTION_STATUS = (s) => ({ conectado: 'connected', desconectado: 'disconnected' }[s] ?? s);
const CONFIRMATION = (c) => ({ confirmada: 'confirmed', nao_confirmada: 'unconfirmed', sem_confirmacao: 'unconfirmed' }[c] ?? c);

const REASONS = {
  silencio: 'quiet_hours', teto_do_dia: 'daily_limit', intervalo: 'interval',
  conectado: 'connected', desconectado: 'disconnected', conectando: 'connecting', abrindo: 'opening', pareando: 'pairing',
  sem_rede: 'no_network', sem_login: 'no_login', sem_contatos: 'no_contacts', sem_pareamento: 'no_target', sem_numero: 'no_number',
  carteiro_parado: 'courier_stopped', destino_desconhecido: 'unknown_recipient', destino_mudou: 'target_changed',
  conta_errada: 'wrong_account', problema_no_envio: 'send_problem', grupo_sem_acesso: 'group_no_access',
  numero_sem_whatsapp: 'number_not_on_whatsapp', aguardando_whatsapp: 'waiting_for_whatsapp', sem_confirmacao: 'unconfirmed',
  whatsapp_recusou: 'refused_by_whatsapp', passou_da_validade: 'expired', texto_longo: 'text_too_long', texto_vazio: 'empty_text',
  puro_so_para_o_dono: 'plain_owner_only', pedido_ilegivel: 'unreadable_request', arquivo_grande: 'file_too_large',
  arquivo_vazio: 'file_empty', arquivo_sumiu: 'file_missing', arquivo_mudou: 'file_changed',
  sessao_encerrada: 'session_ended', conta_bloqueada: 'account_blocked', outra_conexao: 'replaced', versao_recusada: 'version_refused',
  codigo_venceu: 'code_expired', codigo_recusado: 'code_refused', contatos_ausente: 'contacts_missing',
  contatos_invalido: 'contacts_invalid', contatos_ocupado: 'contacts_busy', fora_da_lista: 'not_listed',
  grande: 'too_large', midia_parou: 'media_stalled', sem_resposta: 'no_answer', desconhecido: 'unknown', tempo: 'timeout',
  nao_apareceu_na_conversa: 'unconfirmed',
};
const SECRET_LABELS = {
  'chave AWS': 'AWS key', 'segredo no formato da AWS': 'secret in AWS format', 'cabeçalho Bearer ou Basic': 'Bearer or Basic header',
  'chave privada': 'private key', 'token JWT': 'JWT token', 'chave de serviço conhecido': 'key of a known service',
  senha: 'password', 'token ou chave': 'token or key', 'endereço com usuário e senha': 'address with user and password',
  'chave em hexadecimal': 'hexadecimal key', 'sequência longa com cara de chave': 'long sequence that looks like a key',
  'nome de arquivo de credencial': 'credential file name', CPF: 'CPF',
};
function reason(r) {
  if (typeof r !== 'string') return r;
  if (r.startsWith('segredo: ')) {
    const label = r.slice('segredo: '.length);
    return `secret: ${SECRET_LABELS[label] ?? label}`;
  }
  if (REASONS[r]) return REASONS[r];
  if (r.startsWith('envio_')) return `send_${r.slice(6) === 'falhou' ? 'failed' : REASONS[r.slice(6)] ?? r.slice(6)}`;
  if (r.startsWith('erro_')) return `error_${r.slice(5)}`;
  return r;
}

function convertConfig(o) {
  if (!o || typeof o !== 'object') return o;
  const out = {};
  const pick = (oldK, newK, map = (x) => x) => {
    if (oldK in o) out[newK] = map(o[oldK]);
    else if (newK in o) out[newK] = o[newK];
  };
  pick('intervaloMinimoSegundos', 'minIntervalSeconds');
  pick('tetoPorDia', 'dailyLimit');
  pick('reservaUrgentes', 'urgentReserve');
  if ('silencio' in o) out.quietHours = o.silencio === null ? null : { start: o.silencio.inicio, end: o.silencio.fim };
  else if ('quietHours' in o) out.quietHours = o.quietHours;
  pick('repeticaoMinutos', 'repeatMinutes');
  pick('validadeHoras', 'expireHours');
  pick('tamanhoMaximo', 'maxLength');
  pick('guardarDias', 'keepDays');
  pick('reagir', 'react');
  pick('filtrarSegredosDoDono', 'filterOwnerSecrets');
  if (o.arquivos) {
    const a = o.arquivos;
    const f = {};
    if ('midiaMB' in a) f.mediaMB = a.midiaMB;
    if ('documentoMB' in a) f.documentMB = a.documentoMB;
    if ('recebidoMB' in a) f.receivedMB = a.recebidoMB;
    if ('porVez' in a) f.perRequest = a.porVez;
    out.files = { ...a, ...f };
    for (const k of ['midiaMB', 'documentoMB', 'recebidoMB', 'porVez']) delete out.files[k];
  } else if ('files' in o) out.files = o.files;
  if (o.transcricao) {
    const t = o.transcricao;
    out.transcription = { ...(t.comando !== undefined ? { command: t.comando } : {}), ...(t.prazoSegundos !== undefined ? { timeoutSeconds: t.prazoSegundos } : {}), ...t };
    delete out.transcription.comando;
    delete out.transcription.prazoSegundos;
  } else if ('transcription' in o) out.transcription = o.transcription;
  if ('language' in o) out.language = o.language;
  for (const [k, v] of Object.entries(o)) {
    if (['intervaloMinimoSegundos', 'tetoPorDia', 'reservaUrgentes', 'silencio', 'repeticaoMinutos', 'validadeHoras', 'tamanhoMaximo',
      'guardarDias', 'reagir', 'filtrarSegredosDoDono', 'arquivos', 'transcricao'].includes(k)) continue;
    if (!(k in out)) out[k] = v;
  }
  return out;
}

function convertContacts(o) {
  if (!o || typeof o !== 'object') return o;
  const notify = legacyNumber(o.avisos_para ?? o.notify_to);
  const oldConversations = o.conversas ?? o.conversations ?? {};
  let ownerFromGroup = null;
  const conversations = {};
  for (const [alias, x] of Object.entries(oldConversations)) {
    if (!x || typeof x !== 'object') { conversations[ALIAS(alias)] = x; continue; }
    const c = {};
    if ('tipo' in x || 'type' in x) c.type = TYPE(x.tipo ?? x.type);
    if ('nome' in x || 'name' in x) c.name = x.nome ?? x.name;
    if ('id' in x) c.id = x.id;
    if ('projeto' in x || 'project' in x) c.project = x.projeto ?? x.project;
    if ('numero' in x || 'number' in x) c.number = legacyNumber(x.numero ?? x.number);
    if ('permissao' in x || 'permission' in x) c.permission = PERMISSION(x.permissao ?? x.permission);
    const oldParts = x.participantes ?? x.participants;
    if (Array.isArray(oldParts)) {
      c.participants = oldParts.map((p) => {
        if (!p || typeof p !== 'object') return p;
        const q = {};
        const oldAlias = p.apelido ?? p.alias;
        q.alias = ALIAS(oldAlias);
        if ('numero' in p || 'number' in p) q.number = legacyNumber(p.numero ?? p.number);
        if ('papel' in p || 'role' in p) q.role = ROLE(p.papel ?? p.role);
        if ('permissao' in p || 'permission' in p) q.permission = PERMISSION(p.permissao ?? p.permission);
        const role = p.papel ?? p.role;
        const num = q.number;
        if (!ownerFromGroup && role === 'dono' && notify && sameNumber(cleanNumber(num), cleanNumber(notify))) ownerFromGroup = oldAlias;
        for (const [k, v] of Object.entries(p)) if (!['apelido', 'alias', 'numero', 'number', 'papel', 'role', 'permissao', 'permission'].includes(k)) q[k] = v;
        return q;
      });
    }
    for (const [k, v] of Object.entries(x)) {
      if (!['tipo', 'type', 'nome', 'name', 'id', 'projeto', 'project', 'numero', 'number', 'permissao', 'permission', 'participantes', 'participants'].includes(k)) c[k] = v;
    }
    conversations[ALIAS(alias)] = c;
  }
  let ownerAlias = o.apelido_dono ?? o.owner_alias;
  if (ownerAlias == null) ownerAlias = ownerFromGroup;
  const out = {};
  if ('envia_de' in o || 'send_from' in o) out.send_from = legacyNumber(o.envia_de ?? o.send_from);
  if ('avisos_para' in o || 'notify_to' in o) out.notify_to = notify;
  if (ownerAlias != null) out.owner_alias = ALIAS(ownerAlias);
  out.conversations = conversations;
  for (const [k, v] of Object.entries(o)) {
    if (['envia_de', 'send_from', 'avisos_para', 'notify_to', 'apelido_dono', 'owner_alias', 'conversas', 'conversations'].includes(k)) continue;
    out[k] = v;
  }
  return out;
}

/** The new pairing, only if the old one was for this same number: a destination changed and not confirmed stays unconfirmed. */
function convertPairing(old, contacts, now) {
  const number = cleanNumber(contacts.notify_to);
  if (!old || createHash('sha256').update(`${old.sal}|destino|${number}`).digest('hex') !== old.destino) return null;
  const salt = randomBytes(16).toString('hex');
  return { salt, target: numberDigest(salt, number), created: Number.isFinite(old.criado) ? old.criado : now() };
}

function convertCounter(o) {
  if (!o || typeof o !== 'object') return o;
  const out = {};
  if ('dia' in o || 'day' in o) out.day = o.dia ?? o.day;
  if ('enviadas' in o || 'sent' in o) out.sent = o.enviadas ?? o.sent;
  if ('ultimoEnvio' in o || 'lastSent' in o) out.lastSent = o.ultimoEnvio ?? o.lastSent;
  if ('ultimoGrupo' in o || 'lastBatch' in o) out.lastBatch = o.ultimoGrupo ?? o.lastBatch;
  return out;
}

function convertGroups(o) {
  if (!o || typeof o !== 'object') return o;
  return {
    at: o.quando ?? o.at,
    groups: (o.grupos ?? o.groups ?? []).map((g) => ({
      id: g.id, name: g.nome ?? g.name, alias: g.apelido ? ALIAS(g.apelido) : (g.alias ? ALIAS(g.alias) : null),
    })),
  };
}

const DIAG_TARGET = {
  ok: 'ok', 'ainda não conferido': 'not_checked', 'não está no WhatsApp': 'number_not_on_whatsapp',
  'falta avisos_para, ou contatos.json tem erro': 'no_contacts', 'falta rodar npm run destino': 'no_target',
};
const DIAG_STATUS = { ok: 'ok', grupo_sem_acesso: 'group_no_access', nao_conferido: 'not_checked', numero_sem_whatsapp: 'number_not_on_whatsapp' };
function convertDiagnosis(o) {
  if (!o || typeof o !== 'object') return o;
  const c = o.conexao ?? o.connection ?? {};
  return {
    at: o.quando ?? o.at,
    connection: { status: CONNECTION_STATUS(c.situacao ?? c.status), reason: reason(c.motivo ?? c.reason) },
    login: o.login,
    rightAccount: o.contaCerta ?? o.rightAccount ?? null,
    target: DIAG_TARGET[o.destino ?? o.target] ?? reason(o.destino ?? o.target),
    conversations: (o.conversas ?? o.conversations ?? []).map((x) => ({
      alias: ALIAS(x.apelido ?? x.alias),
      status: DIAG_STATUS[x.situacao ?? x.status] ?? reason(x.situacao ?? x.status),
      missing: x.fora ?? x.missing ?? [],
    })),
  };
}

function convertState(o) {
  if (!o || typeof o !== 'object') return o;
  const conn = o.conexao ?? o.connection;
  const out = { ...o };
  const rename = (oldK, newK) => { if (oldK in o) { out[newK] = o[oldK]; delete out[oldK]; } };
  rename('inicio', 'started');
  rename('batida', 'heartbeat');
  rename('jaConectou', 'everConnected');
  rename('pareado', 'paired');
  rename('fila', 'queue');
  rename('enviadasHoje', 'sentToday');
  rename('tetoPorDia', 'dailyLimit');
  rename('ultimoEnvio', 'lastSent');
  rename('silencio', 'quietHours');
  rename('silencioAgora', 'quietNow');
  rename('dono', 'owner');
  rename('problema', 'problem');
  if (conn) out.connection = { status: CONNECTION_STATUS(conn.situacao ?? conn.status), reason: reason(conn.motivo ?? conn.reason), since: conn.desde ?? conn.since };
  delete out.conexao;
  if (Array.isArray(o.conversas)) out.conversations = o.conversas.map((x) => ({
    alias: ALIAS(x.apelido ?? x.alias), type: TYPE(x.tipo ?? x.type), project: x.projeto ?? x.project, ready: x.pronta ?? x.ready,
  }));
  if (out.owner === 'dono') out.owner = 'owner';
  if (Array.isArray(o.contacts) && o.contacts === 'ok') { /* same */ }
  if (typeof out.contacts === 'string' && !['ok', 'using_previous_list', 'no_list'].includes(out.contacts)) {
    out.contacts = { usando_a_lista_anterior: 'using_previous_list', sem_lista: 'no_list' }[out.contacts] ?? out.contacts;
  }
  delete out.conversas;
  return out;
}

const FILE_TYPE = (t) => ({ Foto: 'photo', Vídeo: 'video', Áudio: 'audio', Documento: 'document', foto: 'photo', áudio: 'audio', documento: 'document' }[t] ?? t);
function legacyError(s) {
  const map = {
    'maior que o limite configurado; veja no celular': 'larger than the configured limit; see it on your phone',
    'não consegui baixar; veja no celular': 'could not download it; see it on your phone',
    'nenhum comando de transcrição configurado': 'no transcription command configured',
  };
  return map[s] ?? s;
}
const fixMentions = (t) => typeof t === 'string'
  ? t.replaceAll('@desconhecido', '@unknown').replaceAll('@carteiro', '@courier') : t;

function convertAttachment(a, received) {
  if (!a || typeof a !== 'object') return a;
  if ('erro' in a || 'error' in a) {
    const out = { error: legacyError(a.erro ?? a.error) };
    if ('tamanho' in a || 'size' in a) out.size = a.tamanho ?? a.size;
    for (const [k, v] of Object.entries(a)) if (!['erro', 'error', 'tamanho', 'size'].includes(k)) out[k] = v;
    return out;
  }
  if ('arquivo' in a || 'file' in a) {
    const file = a.arquivo ?? a.file;
    const mapped = received?.get(file) ?? file;
    const out = { type: FILE_TYPE(a.tipo ?? a.type), mime: a.mime, size: a.tamanho ?? a.size, file: mapped };
    if (typeof a.transcricao === 'string') out.transcript = fixMentions(a.transcricao);
    else if (typeof a.semTranscricao === 'string') out.noTranscript = legacyError(a.semTranscricao);
    else if (typeof a.noTranscript === 'string') out.noTranscript = a.noTranscript;
    else if (typeof a.transcript === 'string') out.transcript = a.transcript;
    return out;
  }
  return a;
}

function convertReply(o, oldReceipts, received) {
  if (!o || typeof o !== 'object') return o;
  const em = o.em ?? o.inReplyTo ?? null;
  let to;
  if ('para' in o && o.para != null) to = convertTo(o.para);
  else if ('to' in o && o.to != null) to = convertTo(o.to);
  else {
    const rec = em ? oldReceipts?.get(em) : null;
    const agent = rec?.agente ?? rec?.agent;
    const project = rec?.projeto ?? rec?.project;
    to = agent ? { agent, project: project ?? '' } : 'inbox';
  }
  const out = {
    id: o.id,
    received: o.recebida ?? o.received,
    inReplyTo: em,
    tag: o.marca ?? o.tag ?? null,
    to,
    text: fixMentions(o.texto ?? o.text ?? ''),
    attachments: (o.anexos ?? o.attachments ?? []).map((a) => convertAttachment(a, received)),
    conversation: ALIAS(o.conversa ?? o.conversation ?? 'dono'),
    from: (o.quem ?? o.from) === 'desconhecido' ? 'unknown' : ALIAS(o.quem ?? o.from ?? 'unknown'),
    role: o.papel !== undefined ? ROLE(o.papel) : (o.role ?? null),
    permission: o.permissao !== undefined ? PERMISSION(o.permissao) : (o.permission ?? null),
    authority: 'autoridade' in o ? AUTHORITY(o.autoridade) : (o.authority ?? null),
  };
  if ('projeto' in o || 'project' in o) out.project = o.projeto ?? o.project;
  if ('tipoDaConversa' in o || 'conversationType' in o) out.conversationType = TYPE(o.tipoDaConversa ?? o.conversationType);
  if ('escrita' in o || 'written' in o) out.written = o.escrita ?? o.written;
  for (const [oldK, newK] of [['avisoDoCarteiro', 'courierNote'], ['encaminhada', 'forwarded'], ['editada', 'edited'], ['incerta', 'uncertain'], ['chamada', 'mentioned']]) {
    if (oldK in o) out[newK] = o[oldK];
    else if (newK in o) out[newK] = o[newK];
  }
  for (const [k, v] of Object.entries(o)) {
    if (!['id', 'recebida', 'received', 'em', 'inReplyTo', 'marca', 'tag', 'para', 'to', 'texto', 'text', 'anexos', 'attachments', 'conversa',
      'conversation', 'projeto', 'project', 'quem', 'from', 'papel', 'role', 'permissao', 'permission', 'autoridade', 'authority', 'tipoDaConversa',
      'conversationType', 'escrita', 'written', 'avisoDoCarteiro', 'courierNote', 'encaminhada', 'forwarded', 'editada', 'edited', 'incerta',
      'uncertain', 'chamada', 'mentioned'].includes(k)) out[k] = v;
  }
  return out;
}

function convertTo(p) {
  if (p === 'recepcao') return 'inbox';
  if (p === 'inbox') return 'inbox';
  if (typeof p === 'string') return p;
  if (typeof p === 'object' && p) return { agent: p.agente ?? p.agent, project: p.projeto ?? p.project };
  return 'inbox';
}

function convertPart(p) {
  if (typeof p !== 'string') return p;
  const m = /^(\d{1,2}) de (\d{1,2})$/.exec(p);
  return m ? `${m[1]} of ${m[2]}` : p;
}

function requestFields(o) {
  const out = {};
  if ('id' in o) out.id = o.id;
  if ('marca' in o || 'tag' in o) out.tag = o.marca ?? o.tag;
  if ('tipo' in o || 'type' in o) out.type = REQUEST_TYPE(o.tipo ?? o.type);
  if ('texto' in o || 'text' in o) out.text = o.texto ?? o.text;
  if ('urgente' in o || 'urgent' in o) out.urgent = o.urgente ?? o.urgent;
  if ('puro' in o || 'plain' in o) out.plain = o.puro ?? o.plain;
  if ('agente' in o || 'agent' in o) out.agent = o.agente ?? o.agent;
  if ('projeto' in o || 'project' in o) out.project = o.projeto ?? o.project;
  if (o.destino != null || o.to != null) out.to = ALIAS(o.destino ?? o.to);
  if ('grupo' in o || 'batch' in o) out.batch = o.grupo ?? o.batch;
  if ('parte' in o || 'part' in o) out.part = convertPart(o.parte ?? o.part);
  const f = o.arquivo ?? o.file;
  if (f && typeof f === 'object') out.file = {
    name: f.nome ?? f.name, size: f.tamanho ?? f.size, sha256: f.sha256, asDocument: f.comoDocumento ?? f.asDocument ?? false,
  };
  return out;
}

function convertReceipt(o) {
  if (!o || typeof o !== 'object') return o;
  const out = requestFields(o);
  if (o.estado !== undefined || o.state !== undefined) out.state = STATE(o.estado ?? o.state);
  if ('motivo' in o || 'reason' in o) out.reason = reason('motivo' in o ? o.motivo : o.reason);
  if ('em' in o) out.mergedInto = o.em;
  if ('mergedInto' in o) out.mergedInto = o.mergedInto;
  if ('chave' in o || 'key' in o) out.key = o.chave ?? o.key;
  if ('vezes' in o || 'times' in o) out.times = o.vezes ?? o.times;
  if ('tentativas' in o || 'attempts' in o) out.attempts = o.tentativas ?? o.attempts;
  if ('tentouEm' in o || 'triedAt' in o) out.triedAt = o.tentouEm ?? o.triedAt;
  if ('mensagemId' in o || 'messageId' in o) out.messageId = o.mensagemId ?? o.messageId;
  if ('criado' in o || 'created' in o) out.created = o.criado ?? o.created;
  if ('atualizado' in o || 'updated' in o) out.updated = o.atualizado ?? o.updated;
  if ('respondida' in o || 'answered' in o) out.answered = o.respondida ?? o.answered;
  if ('confirmacao' in o || 'confirmation' in o) out.confirmation = CONFIRMATION(o.confirmacao ?? o.confirmation);
  for (const [k, v] of Object.entries(o)) {
    if (k in out) continue;
    if (!['estado', 'state', 'motivo', 'reason', 'em', 'chave', 'key', 'vezes', 'times', 'tentativas', 'attempts', 'tentouEm',
      'triedAt', 'mensagemId', 'messageId', 'criado', 'created', 'atualizado', 'updated', 'respondida', 'answered', 'confirmacao',
      'confirmation', 'id', 'marca', 'tag', 'tipo', 'type', 'texto', 'text', 'urgente', 'urgent', 'puro', 'plain', 'agente', 'agent',
      'projeto', 'project', 'destino', 'to', 'grupo', 'batch', 'parte', 'part', 'arquivo', 'file'].includes(k)) out[k] = v;
  }
  return out;
}

function convertIncoming(o) {
  if (!o || typeof o !== 'object') return o;
  return {
    conversation: ALIAS(o.conversa ?? o.conversation),
    arrived: o.chegou ?? o.arrived,
    update: !!(o.atualizacao ?? o.update),
    undecrypted: !!(o.cifrada ?? o.undecrypted),
    after: o.apos ?? o.after ?? 0,
    key: o.chave ?? o.key,
    msg: o.msg,
  };
}

function renameReceived(name) {
  const m = /^(Foto|Vídeo|Áudio|Documento) - WhatsApp \((\d{2})-(\d{2})-(\d{4})\) - (\d{2}) (.*)$/.exec(name);
  if (!m) return name;
  const prefix = { Foto: 'Photo', Vídeo: 'Video', Áudio: 'Audio', Documento: 'Document' }[m[1]];
  return `${prefix} - WhatsApp (${m[4]}-${m[3]}-${m[2]}) - ${m[5]} ${m[6]}`;
}

function copyFile(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
}

function listFiles(folder) {
  try { return fs.readdirSync(folder, { withFileTypes: true }); } catch { return []; }
}

function copyTree(from, to) {
  for (const e of listFiles(from)) {
    const a = path.join(from, e.name);
    const b = path.join(to, e.name);
    if (e.isDirectory()) { fs.mkdirSync(b, { recursive: true }); copyTree(a, b); } else if (e.isFile()) copyFile(a, b);
  }
}

/**
 * What each listener already received. The key of a listener is a digest that starts with a word, and the word changed with the language: a mark
 * copied under the old key would be ignored, and messages already answered would arrive again as new requests.
 */
export function copyReadMarks(from, to) {
  const keys = new Map();
  for (const e of listFiles(from.listeners)) {
    const o = e.isFile() && e.name.endsWith('.json') ? readJson(path.join(from.listeners, e.name), null) : null;
    if (!o || typeof o !== 'object') continue;
    const seed = o.recepcao === true ? 'listen|inbox' : `listen|${o.agente ?? ''}|${o.projeto ?? ''}`;
    const key = createHash('sha256').update(seed).digest('hex').slice(0, 16);
    keys.set(e.name.slice(0, -5), key);
    // Heartbeat zero: nobody is listening in the new folder yet.
    writeJson(path.join(to.listeners, `${key}.json`), { agent: o.agente ?? '', project: o.projeto ?? '', inbox: o.recepcao === true, instance: o.instancia ?? '', heartbeat: 0 });
  }
  for (const e of listFiles(from.read)) {
    if (!e.isFile()) continue;
    const [reader, ...rest] = e.name.split('.');
    copyFile(path.join(from.read, e.name), path.join(to.read, [keys.get(reader) ?? reader, ...rest].join('.')));
  }
}

/** In the folder still being written. It says the folder is ours and may be started over. */
const UNFINISHED = 'migration-unfinished';

/** Why the old courier cannot be copied now, or null. The stop mark is what keeps agents from starting it again; a dead process is not enough. */
function oldInTheWay(source, otherSide) {
  if (oldCourierAlive(source)) return 'old_running';
  if (!fs.existsSync(path.join(source, 'desligado'))) return 'old_not_stopped';
  return otherSide(source) && fs.existsSync(path.join(source, 'trava.json')) ? 'old_unseen' : null;
}

/** The voice may be set up in the new folder before migrating: it is a setting, and stays. */
const VOICE_FILES = ['voice.env', 'voice-usage.json'];

/** Why the new folder cannot be replaced, or null. What it may have is what the courier itself creates, without list and without login. */
function targetInTheWay(dest) {
  if (!fs.existsSync(dest)) return null;
  if (!fs.statSync(dest).isDirectory()) return 'target_not_empty';
  if (fs.existsSync(path.join(dest, 'contacts.json'))) return 'target_exists';
  const pid = readJson(path.join(dest, 'lock.json'), null)?.pid;
  if (listFiles(path.join(dest, 'session')).length || (pid && isAlive(pid))) return 'target_login';
  const known = new Set(['courier.log.1', 'session', 'incoming', 'outbox', 'receipts', 'replies', 'transcribe', 'read', 'listeners', 'attachments', 'received', 'commands', 'reactions', 'state.json',
    'config.json', 'counter.json', 'pairing.json', 'seen.json', 'quotes.json', 'contact-requests.json', 'guests.json', 'guest-replies', 'backup-notice.json', 'groups.json', 'stopped-by-owner', 'diagnosis.json', 'lock.json', 'code.json', 'courier.log',
    ...VOICE_FILES]);
  return listFiles(dest).some((e) => !known.has(e.name)) ? 'target_not_empty' : null;
}

/** Renames a folder. On Windows the antivirus may hold it for a moment. */
function renameFolder(from, to) {
  for (let i = 0; ; i++) {
    try { fs.renameSync(from, to); return; } catch (e) {
      if (i >= 20 || !['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
}

/** Empties our own temporary folder. The mark stays until the end: if this is interrupted too, what is left is still known as ours. */
function emptyWork(work) {
  for (const e of listFiles(work)) if (e.name !== UNFINISHED) fs.rmSync(path.join(work, e.name), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

const real = (p) => { try { return fs.realpathSync(p); } catch { return p; } };
const inside = (a, b) => { const r = path.relative(a, b); return !r || (!r.startsWith('..') && !path.isAbsolute(r)); };

/** Copies the old folder. `otherSide` and `beforeSwap` (called with the copy complete and not yet in place) are replaced in tests. */
export function migrate({ from, to, now = Date.now, home = os.homedir(), otherSide = fromOtherSide, beforeSwap = () => {} } = {}) {
  const source = from ? path.resolve(from) : findLegacyDir(home);
  if (!source || !fs.existsSync(source)) return { ok: false, reason: 'not_found', names: LEGACY_FOLDERS.join(', ') };
  if (!fs.existsSync(path.join(source, 'contatos.json'))) return { ok: false, reason: 'not_old', from: source };
  const dest = path.resolve(to ?? defaultDir(home));
  const work = `${dest}.migrating`;
  const no = (reason, more = {}) => ({ ok: false, reason, from: source, to: dest, ...more });
  if ([dest, work].some((p) => inside(real(source), real(p)) || inside(real(p), real(source)))) return no('same_dir');
  const check = () => oldInTheWay(source, otherSide) ?? targetInTheWay(dest);
  const reason = check();
  if (reason) return no(reason);
  const contacts = convertContacts(readJson(path.join(source, 'contatos.json'), null));
  if (!contacts || !cleanNumber(contacts.notify_to)) return no('bad_contacts');

  // What an interrupted migration left is only a copy: it starts over. Anything else with that name is not touched.
  if (fs.existsSync(work)) {
    if (fs.lstatSync(work).isSymbolicLink() || (listFiles(work).length && !fs.existsSync(path.join(work, UNFINISHED)))) return no('leftover', { work });
    emptyWork(work);
  }
  fs.mkdirSync(work, { recursive: true });
  fs.writeFileSync(path.join(work, UNFINISHED), '');
  const paired = copyAll(source, paths(work), contacts, readJson(path.join(dest, 'config.json'), null), now);
  for (const name of VOICE_FILES) if (fs.existsSync(path.join(dest, name))) copyFile(path.join(dest, name), path.join(work, name));

  beforeSwap();
  // Someone may have started the old one, or used the new folder, during the copy.
  const late = check();
  if (late) {
    emptyWork(work); // no spare copy of the login is left behind
    fs.rmSync(work, { recursive: true, force: true });
    return no(late);
  }
  let aside = null;
  if (fs.existsSync(dest)) {
    for (let i = 1; !aside; i++) if (!fs.existsSync(`${dest}.before-migration-${i}`)) aside = `${dest}.before-migration-${i}`;
    renameFolder(dest, aside);
  }
  try { renameFolder(work, dest); } catch (e) { if (aside) renameFolder(aside, dest); throw e; }
  fs.rmSync(path.join(dest, UNFINISHED), { force: true });
  if (aside && !fs.readdirSync(aside, { withFileTypes: true, recursive: true }).some((e) => !e.isDirectory())) {
    fs.rmSync(aside, { recursive: true, force: true }); // only the empty folders any command creates
    aside = null;
  }
  return { ok: true, from: source, to: dest, aside, paired };
}

/** Writes the whole old folder in the new format to `c`. Returns whether the destination was already confirmed. */
function copyAll(source, c, contacts, existingConfig, now) {
  const old = (name) => path.join(source, name);

  writeJson(c.contacts, contacts);
  const pairing = convertPairing(readJson(old('pareamento.json'), null), contacts, now);
  if (pairing) writeJson(c.pairing, pairing);

  // A setting already made in the new folder, such as the language, stays when the old one has nothing about it.
  const config = { ...existingConfig, ...convertConfig(readJson(old('config.json'), {})) };
  if (Object.keys(config).length) writeJson(c.config, config);
  if (fs.existsSync(old('contagem.json'))) writeJson(c.counter, convertCounter(readJson(old('contagem.json'), {})));
  if (fs.existsSync(old('vistas.json'))) writeJson(c.seen, readJson(old('vistas.json'), []));
  if (fs.existsSync(old('grupos.json'))) writeJson(c.groups, convertGroups(readJson(old('grupos.json'), {})));
  if (fs.existsSync(old('diagnostico.json'))) writeJson(c.diagnosis, convertDiagnosis(readJson(old('diagnostico.json'), {})));
  if (fs.existsSync(old('estado.json'))) writeJson(c.state, convertState(readJson(old('estado.json'), {})));
  if (fs.existsSync(old('registro.log'))) copyFile(old('registro.log'), c.log);
  // The stop mark is not copied: it belongs to the old courier, and here it would keep the agents from starting the new one.

  // login and session numbers
  for (const e of listFiles(old('sessao'))) {
    if (!e.isFile()) continue;
    const n = e.name;
    let target;
    if (n === 'numeros.json') {
      const raw = readJson(path.join(old('sessao'), n), {});
      const numbers = {};
      for (const [num, v] of Object.entries(raw ?? {})) {
        if (v && typeof v === 'object') numbers[num] = { canonical: v.canonico ?? v.canonical, at: v.em ?? v.at };
      }
      writeJson(path.join(c.session, 'numbers.json'), numbers);
      continue;
    }
    if (n === 'login.db' || n === 'login.db-wal' || n === 'login.db-shm') target = path.join(c.session, n);
    else if (n === 'login.copia.db' || n === 'login.copia.db-wal' || n === 'login.copia.db-shm') target = path.join(c.session, n.replace('login.copia.db', 'login.copy.db'));
    else if (n.startsWith('antigo-')) target = path.join(c.session, n.replace(/^antigo-/, 'old-'));
    else if (n.startsWith('estragado-')) target = path.join(c.session, n.replace(/^estragado-/, 'damaged-'));
    else if (n.startsWith('prova-')) target = path.join(c.session, n.replace(/^prova-/, 'trial-'));
    else target = path.join(c.session, n);
    copyFile(path.join(old('sessao'), n), target);
  }

  // received files: copy and rename the old pattern; keep the map for reply attachments.
  const receivedMap = new Map();
  const copyReceived = (rel = '') => {
    for (const e of listFiles(path.join(old('recebidos'), rel))) {
      const relOld = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { copyReceived(relOld); continue; }
      if (!e.isFile()) continue;
      const newName = renameReceived(e.name);
      const relNew = rel ? `${rel}/${newName}` : newName;
      copyFile(path.join(old('recebidos'), ...relOld.split('/')), path.join(c.received, ...relNew.split('/')));
      receivedMap.set(relOld, relNew);
    }
  };
  copyReceived();

  // receipts and replies (an old reply without `para` is routed by the receipt of its question)
  const oldReceipts = new Map();
  const receiptsFolder = old('recibos');
  for (const e of listFiles(receiptsFolder)) {
    if (!e.isFile() || !e.name.endsWith('.json')) continue;
    const raw = readJson(path.join(receiptsFolder, e.name), null);
    if (raw && raw.id) oldReceipts.set(raw.id, raw);
    writeJson(path.join(c.receipts, e.name), convertReceipt(raw));
  }
  for (const [folder, targetFolder] of [['respostas', c.replies], ['transcrever', c.transcribe]]) {
    for (const e of listFiles(old(folder))) {
      if (!e.isFile() || !e.name.endsWith('.json')) continue;
      writeJson(path.join(targetFolder, e.name), convertReply(readJson(path.join(old(folder), e.name), null), oldReceipts, receivedMap));
    }
  }
  for (const e of listFiles(old('saida'))) {
    if (!e.isFile() || !e.name.endsWith('.json')) continue;
    const raw = readJson(path.join(old('saida'), e.name), null);
    if (raw && typeof raw === 'object') writeJson(path.join(c.outbox, e.name), requestFields(raw)); // a damaged one could not go out anyway
  }
  if (fs.existsSync(old('anexos'))) copyTree(old('anexos'), c.attachments);
  for (const e of listFiles(old('chegadas'))) {
    if (!e.isFile()) continue;
    if (e.name.endsWith('.estragada')) { copyFile(path.join(old('chegadas'), e.name), path.join(c.incoming, e.name.replace(/\.estragada$/, '.damaged'))); continue; }
    if (e.name.endsWith('.parte.tmp')) { copyFile(path.join(old('chegadas'), e.name), path.join(c.incoming, e.name.replace(/\.parte\.tmp$/, '.part.tmp'))); continue; }
    if (e.name.endsWith('.json')) writeJson(path.join(c.incoming, e.name), convertIncoming(readJson(path.join(old('chegadas'), e.name), null)));
  }
  copyReadMarks({ read: old('lidas'), listeners: old('ouvintes') }, c);

  return !!pairing;
}

function main(args = process.argv.slice(2)) {
  let from;
  let to;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--from' && i + 1 < args.length) from = args[++i];
    else if ((args[i] === '--dir' || args[i] === '--to') && i + 1 < args.length) to = args[++i];
    else {
      console.error(localeFor(readJson(path.join(defaultDir(), 'config.json'))).migrate.usage);
      return 2;
    }
  }
  const destination = to ?? defaultDir();
  const L = localeFor(readJson(path.join(destination, 'config.json')));
  let r;
  try { r = migrate({ from, to: destination }); } catch (e) { console.error(L.migrate.failed(e.code ?? e.name)); return 1; }
  if (!r.ok) {
    const M = L.migrate;
    if (r.reason === 'not_found') console.error(M.notFound(r.names));
    else if (r.reason === 'not_old') console.error(M.notOld(r.from));
    else if (r.reason === 'old_running') console.error(M.oldRunning(r.from));
    else if (r.reason === 'old_not_stopped') console.error(M.oldNotStopped(r.from));
    else if (r.reason === 'old_unseen') console.error(M.oldUnseen(r.from));
    else if (r.reason === 'bad_contacts') console.error(M.badContacts(r.from));
    else if (r.reason === 'target_login') console.error(M.targetLogin(r.to));
    else if (r.reason === 'target_not_empty') console.error(M.targetNotEmpty(r.to));
    else if (r.reason === 'leftover') console.error(M.leftover(r.work));
    else if (r.reason === 'same_dir') console.error(M.sameDir);
    else console.error(M.targetExists(r.to));
    return 1;
  }
  console.log(L.migrate.done(r.from, r.to));
  if (r.aside) console.log(L.migrate.aside(r.aside));
  if (!r.paired) console.log(L.migrate.needsTarget);
  console.log(L.migrate.next);
  console.log(L.migrate.warning);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main();
