/** Migration from the old data folder: fictional data, no network, old folder untouched. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import { paths, readJson, writeJson } from '../src/files.mjs';
import { numberDigest, readList } from '../src/contacts.mjs';
import { migrate, findLegacyDir } from '../src/migrate.mjs';
import { ROOT, findPython } from '../src/python.mjs';
import { newDir, deleteDir } from './helpers.mjs';

const OWNER = '5511900000000';
const ACCOUNT = '5511933333333';
let oldDir, newDirPath;
afterEach(async () => {
  if (oldDir) await deleteDir(oldDir);
  if (newDirPath) for (const n of ['', '.migrating', '.before-migration-1']) if (fs.existsSync(newDirPath + n)) await deleteDir(newDirPath + n);
  oldDir = newDirPath = undefined;
});

/** The old program's digest of the confirmed destination. */
const oldDigest = (n) => createHash('sha256').update(`sal-antigo|destino|${n}`).digest('hex');

function oldData() {
  oldDir = newDir();
  newDirPath = newDir();
  fs.mkdirSync(path.join(oldDir, 'sessao'), { recursive: true });
  fs.mkdirSync(path.join(oldDir, 'respostas'), { recursive: true });
  fs.mkdirSync(path.join(oldDir, 'recibos'), { recursive: true });
  fs.mkdirSync(path.join(oldDir, 'recebidos', '2026-01-02'), { recursive: true });
  fs.mkdirSync(path.join(oldDir, 'saida'), { recursive: true });
  fs.mkdirSync(path.join(oldDir, 'chegadas'), { recursive: true });
  writeJson(path.join(oldDir, 'contatos.json'), {
    envia_de: ACCOUNT,
    avisos_para: OWNER,
    conversas: {
      time: {
        tipo: 'grupo', nome: 'Time da loja', id: '120363000000000001@g.us', projeto: 'minha-loja',
        participantes: [
          { apelido: 'rita', numero: OWNER, papel: 'dono' },
          { apelido: 'ana', numero: '5511944444444', permissao: 'leitura' },
          { apelido: 'beto', numero: '5511955555555', permissao: 'execucao' },
        ],
      },
      bia: { tipo: 'pessoa', numero: '5511911111111', projeto: 'minha-loja', permissao: 'leitura' },
      dono: { tipo: 'pessoa', numero: '5511922222222', projeto: 'minha-loja' },
    },
  });
  writeJson(path.join(oldDir, 'config.json'), {
    intervaloMinimoSegundos: 30, tetoPorDia: 20, reservaUrgentes: 5, silencio: { inicio: '23:00', fim: '06:00' },
    repeticaoMinutos: 15, validadeHoras: 12, tamanhoMaximo: 1200, guardarDias: 7, reagir: false,
    filtrarSegredosDoDono: false, arquivos: { midiaMB: 5, documentoMB: 8, recebidoMB: 9, porVez: 3 },
    transcricao: { comando: ['C:/fake/python.exe', 'C:/fake/transcribe.py'], prazoSegundos: 60 },
  });
  writeJson(path.join(oldDir, 'pareamento.json'), { sal: 'sal-antigo', destino: oldDigest(OWNER), criado: 1700000000000 });
  writeJson(path.join(oldDir, 'contagem.json'), { dia: '2026-01-02', enviadas: 2, ultimoEnvio: 1700000000000, ultimoGrupo: 'aabbccdd' });
  writeJson(path.join(oldDir, 'vistas.json'), ['um', 'dois']);
  writeJson(path.join(oldDir, 'grupos.json'), { quando: 1700000000000, grupos: [{ id: '12345-1@g.us', nome: 'Time', apelido: 'time' }] });
  writeJson(path.join(oldDir, 'diagnostico.json'), {
    quando: 1700000000000, conexao: { situacao: 'conectado', motivo: 'conectado' }, login: true, contaCerta: true,
    destino: 'ok', conversas: [{ apelido: 'time', situacao: 'grupo_sem_acesso', fora: ['ana'] }],
  });
  writeJson(path.join(oldDir, 'estado.json'), {
    pid: 1234, inicio: 1700000000000, batida: 1700000001000, conexao: { situacao: 'desconectado', motivo: 'sem_login', desde: 1700000002000 },
    jaConectou: true, pareado: true, fila: 1, enviadasHoje: 3, tetoPorDia: 40, ultimoEnvio: 1700000003000,
    silencio: { start: '22:00', end: '07:00' }, silencioAgora: false, dono: 'dono', conversas: [{ apelido: 'time', tipo: 'grupo', projeto: 'minha-loja', pronta: true }],
    problema: null, contatos: 'ok',
  });
  fs.writeFileSync(path.join(oldDir, 'sessao', 'login.db'), 'banco de mentira');
  fs.writeFileSync(path.join(oldDir, 'sessao', 'login.db-wal'), 'wal de mentira');
  fs.writeFileSync(path.join(oldDir, 'sessao', 'login.db-shm'), 'shm de mentira');
  fs.writeFileSync(path.join(oldDir, 'sessao', 'login.copia.db'), 'copia de mentira');
  fs.writeFileSync(path.join(oldDir, 'sessao', 'antigo-1-login.db'), 'antigo');
  writeJson(path.join(oldDir, 'sessao', 'numeros.json'), { [OWNER]: { canonico: OWNER, em: 1700000000000 } });
  fs.writeFileSync(path.join(oldDir, 'recebidos', '2026-01-02', 'Foto - WhatsApp (02-01-2026) - 01 praia.jpg'), 'jpg');
  writeJson(path.join(oldDir, 'recibos', '1700000000000-1234abcd.json'), {
    id: '1700000000000-1234abcd', marca: '#ab12', tipo: 'pergunta', texto: 'A ou B?', agente: 'Codex', projeto: 'demo',
    estado: 'enviada', motivo: null, confirmacao: 'confirmada', criado: 1700000000000, atualizado: 1700000001000, respondida: 1700000002000,
  });
  writeJson(path.join(oldDir, 'respostas', '1700000000001-9999aaaa.json'), {
    id: '1700000000001-9999aaaa', recebida: 1700000002000, em: '1700000000000-1234abcd', marca: '#ab12', texto: 'opção A @desconhecido',
    anexos: [{
      tipo: 'Foto', mime: 'image/jpeg', tamanho: 3, arquivo: '2026-01-02/Foto - WhatsApp (02-01-2026) - 01 praia.jpg', transcricao: 'texto',
    }],
    conversa: 'dono', quem: 'dono', papel: 'dono', permissao: 'execucao', autoridade: 'dono',
  });
  writeJson(path.join(oldDir, 'respostas', '1700000000002-8888bbbb.json'), {
    id: '1700000000002-8888bbbb', recebida: 1700000003000, em: null, texto: 'sem nome', para: 'recepcao',
    anexos: [{ arquivo: 'arquivo/perdido', tipo: 'Documento', tamanho: 1, semTranscricao: 'nenhum comando de transcrição configurado' }],
  });
  writeJson(path.join(oldDir, 'saida', '1700000000003-7777cccc.json'), {
    id: '1700000000003-7777cccc', marca: '#cd34', tipo: 'arquivo', texto: 'olha', urgente: true, agente: 'Codex', projeto: 'demo',
    grupo: 'aabbccdd', parte: '2 de 3', arquivo: { nome: 'foto.jpg', tamanho: 4, sha256: 'a'.repeat(64), comoDocumento: true },
  });
  fs.mkdirSync(path.join(oldDir, 'anexos', '1700000000003-7777cccc'), { recursive: true });
  fs.writeFileSync(path.join(oldDir, 'anexos', '1700000000003-7777cccc', 'foto.jpg'), 'foto');
  writeJson(path.join(oldDir, 'chegadas', '1-abcdef01.json'), {
    conversa: 'time', chegou: 1700000000000, atualizacao: false, cifrada: false, apos: 0,
    chave: { remoteJid: 'x', id: 'id' }, msg: 'base64',
  });
  fs.writeFileSync(path.join(oldDir, 'chegadas', '2-bad.json.estragada'), '{');
  fs.writeFileSync(path.join(oldDir, 'desligado'), '');
  fs.writeFileSync(path.join(oldDir, 'registro.log'), 'linha antiga\n');
}

test('old folder is found only by its legacy names; nothing changes without it', () => {
  const home = newDir();
  try {
    assert.equal(findLegacyDir(home), null);
    const old = path.join(home, '.aviso-whatsapp');
    fs.mkdirSync(old);
    assert.equal(findLegacyDir(home), old);
    writeJson(path.join(old, 'contatos.json'), {});
    const newer = path.join(home, '.carteiro-whatsapp');
    fs.mkdirSync(newer);
    writeJson(path.join(newer, 'contatos.json'), {});
    assert.equal(findLegacyDir(home), newer);
    assert.equal(migrate({ from: path.join(home, 'nao-existe'), to: path.join(home, 'novo') }).reason, 'not_found');
    fs.mkdirSync(path.join(home, 'vazia'));
    assert.equal(migrate({ from: path.join(home, 'vazia'), to: path.join(home, 'novo') }).reason, 'not_old');
  } finally { deleteDir(home); }
});

test('copies a fictional old folder to the new contract without deleting or changing the old one', () => {
  oldData();
  const before = fs.readFileSync(path.join(oldDir, 'contatos.json'), 'utf8');
  const r = migrate({ from: oldDir, to: newDirPath, now: () => 1700000009000 });
  assert.equal(r.ok, true, JSON.stringify(r));
  const c = paths(newDirPath);
  const contacts = readJson(c.contacts);
  assert.equal(contacts.send_from, `+${ACCOUNT}`);
  assert.equal(contacts.notify_to, `+${OWNER}`);
  assert.equal(contacts.owner_alias, 'rita', 'owner alias comes from the group participant when apelido_dono is missing');
  assert.deepEqual(contacts.conversations.time.participants.map((p) => [p.alias, p.role, p.permission]), [['rita', 'owner', undefined], ['ana', undefined, 'read'], ['beto', undefined, 'execute']]);
  assert.equal(contacts.conversations.bia.type, 'person');
  assert.equal(contacts.conversations.bia.project, 'minha-loja');
  assert.ok(contacts.conversations.owner, 'reserved alias dono becomes owner');
  assert.equal(contacts.conversations.time.name, 'Time da loja');
  assert.equal(contacts.envia_de, undefined);
  assert.equal(contacts.conversas, undefined);

  assert.deepEqual(readJson(c.config), {
    minIntervalSeconds: 30, dailyLimit: 20, urgentReserve: 5, quietHours: { start: '23:00', end: '06:00' }, repeatMinutes: 15,
    expireHours: 12, maxLength: 1200, keepDays: 7, react: false, filterOwnerSecrets: false,
    files: { mediaMB: 5, documentMB: 8, receivedMB: 9, perRequest: 3 },
    transcription: { command: ['C:/fake/python.exe', 'C:/fake/transcribe.py'], timeoutSeconds: 60 },
  });
  const pairing = readJson(c.pairing);
  assert.notEqual(pairing.salt, 'sal-antigo');
  assert.notEqual(pairing.target, oldDigest(OWNER));
  assert.equal(r.paired, true);
  assert.equal(pairing.target, numberDigest(pairing.salt, OWNER));
  assert.equal(pairing.created, 1700000000000);
  assert.deepEqual(readJson(c.counter), { day: '2026-01-02', sent: 2, lastSent: 1700000000000, lastBatch: 'aabbccdd' });
  assert.deepEqual(readJson(c.seen), ['um', 'dois']);
  assert.deepEqual(readJson(c.groups), { at: 1700000000000, groups: [{ id: '12345-1@g.us', name: 'Time', alias: 'time' }] });
  assert.deepEqual(readJson(c.diagnosis), {
    at: 1700000000000, connection: { status: 'connected', reason: 'connected' }, login: true, rightAccount: true, target: 'ok',
    conversations: [{ alias: 'time', status: 'group_no_access', missing: ['ana'] }],
  });
  const state = readJson(c.state);
  assert.equal(state.connection.status, 'disconnected');
  assert.equal(state.connection.reason, 'no_login');
  assert.equal(state.owner, 'owner');
  assert.equal(state.sentToday, 3);
  assert.equal(state.conversations[0].alias, 'time');
  assert.equal(state.inicio, undefined);
  assert.equal(fs.readFileSync(c.log, 'utf8'), 'linha antiga\n');
  assert.equal(fs.existsSync(c.stopped), false, 'the stop mark belongs to the old courier');
  assert.deepEqual(fs.readdirSync(newDirPath).filter((n) => n.includes('migration')), []);
  assert.deepEqual([newDirPath + '.migrating', newDirPath + '.before-migration-1'].map((p) => fs.existsSync(p)), [false, false]);

  assert.equal(fs.readFileSync(path.join(c.session, 'login.db'), 'utf8'), 'banco de mentira');
  assert.equal(fs.readFileSync(path.join(c.session, 'login.db-wal'), 'utf8'), 'wal de mentira');
  assert.equal(fs.readFileSync(path.join(c.session, 'login.db-shm'), 'utf8'), 'shm de mentira');
  assert.equal(fs.readFileSync(path.join(c.session, 'login.copy.db'), 'utf8'), 'copia de mentira');
  assert.equal(fs.readFileSync(path.join(c.session, 'old-1-login.db'), 'utf8'), 'antigo');
  assert.deepEqual(readJson(path.join(c.session, 'numbers.json')), { [OWNER]: { canonical: OWNER, at: 1700000000000 } });

  const receipt = readJson(path.join(c.receipts, '1700000000000-1234abcd.json'));
  assert.deepEqual([receipt.state, receipt.confirmation, receipt.tag, receipt.type, receipt.reason], ['sent', 'confirmed', '#ab12', 'question', null]);
  const [reply, reply2] = fs.readdirSync(c.replies).sort().map((n) => readJson(path.join(c.replies, n)));
  assert.deepEqual([reply.inReplyTo, reply.to, reply.text, reply.attachments[0].type, reply.attachments[0].file, reply.attachments[0].transcript],
    ['1700000000000-1234abcd', { agent: 'Codex', project: 'demo' }, 'opção A @unknown', 'photo',
      '2026-01-02/Photo - WhatsApp (2026-01-02) - 01 praia.jpg', 'texto']);
  assert.deepEqual([reply.from, reply.role, reply.permission, reply.authority, reply.conversation], ['owner', 'owner', 'execute', 'owner', 'owner']);
  assert.equal(fs.readFileSync(path.join(c.received, '2026-01-02', 'Photo - WhatsApp (2026-01-02) - 01 praia.jpg'), 'utf8'), 'jpg');
  assert.equal(reply2.to, 'inbox');
  assert.deepEqual(reply2.attachments[0], { type: 'document', size: 1, file: 'arquivo/perdido', noTranscript: 'no transcription command configured' });

  const request = readJson(path.join(c.outbox, '1700000000003-7777cccc.json'));
  assert.deepEqual([request.tag, request.type, request.text, request.urgent, request.part, request.file.asDocument],
    ['#cd34', 'file', 'olha', true, '2 of 3', true]);
  assert.equal(fs.readFileSync(path.join(c.attachments, '1700000000003-7777cccc', 'foto.jpg'), 'utf8'), 'foto');
  assert.deepEqual(readJson(path.join(c.incoming, '1-abcdef01.json')).conversation, 'time');
  assert.equal(fs.existsSync(path.join(c.incoming, '2-bad.json.damaged')), true);

  // the old folder is untouched
  assert.equal(fs.readFileSync(path.join(oldDir, 'contatos.json'), 'utf8'), before);
  assert.equal(fs.existsSync(path.join(oldDir, 'sessao', 'login.db')), true);
});

test('a message already delivered to a listener stays delivered: the marks follow the new key of each listener', (t) => {
  oldData();
  const key = (seed) => createHash('sha256').update(seed).digest('hex').slice(0, 16);
  const [project, inbox, session] = [key('escuta|Claude Ação|demo'), key('escuta|recepcao'), key('Codex|demo')];
  for (const d of ['ouvintes', 'lidas']) fs.mkdirSync(path.join(oldDir, d));
  writeJson(path.join(oldDir, 'ouvintes', `${project}.json`), { agente: 'Claude Ação', projeto: 'demo', recepcao: false, instancia: 'aa', batida: Date.now() });
  writeJson(path.join(oldDir, 'ouvintes', `${inbox}.json`), { agente: 'Claude Ação', projeto: 'demo', recepcao: true, instancia: 'aa', batida: Date.now() });
  for (const r of [project, inbox]) writeJson(path.join(oldDir, 'lidas', `${r}.1700000000001-9999aaaa.json`), 1);
  writeJson(path.join(oldDir, 'lidas', `${session}.json`), ['1700000000001-9999aaaa']);
  migrate({ from: oldDir, to: newDirPath });
  const c = paths(newDirPath);
  const [newProject, newInbox] = [key('listen|Claude Ação|demo'), key('listen|inbox')];
  assert.deepEqual(fs.readdirSync(c.read).sort(), [`${newProject}.1700000000001-9999aaaa.json`, `${newInbox}.1700000000001-9999aaaa.json`, `${session}.json`].sort());
  assert.deepEqual(fs.readdirSync(c.listeners).sort(), [`${newProject}.json`, `${newInbox}.json`].sort());
  assert.deepEqual(readJson(path.join(c.listeners, `${newInbox}.json`)), { agent: 'Claude Ação', project: 'demo', inbox: true, instance: 'aa', heartbeat: 0 });
  // The keys above have to be the ones the client computes.
  const python = findPython();
  if (!python) return t.diagnostic('no Python here: keys not compared with the client');
  const r = spawnSync(python.command[0], [...python.command.slice(1), '-c',
    "import core; c = core.Client('Claude A\\u00e7\\u00e3o', 'demo'); print(c._listen_reader(False), c._listen_reader(True))"], { cwd: path.join(ROOT, 'client'), encoding: 'utf8' });
  assert.equal(r.stdout.trim(), `${newProject} ${newInbox}`, r.stderr);
});

test('refuses a live old courier and an occupied destination; CLI warns not to run both folders', () => {
  oldData();
  writeJson(path.join(oldDir, 'trava.json'), { pid: process.pid, criada: Date.now(), token: 'x' });
  assert.equal(migrate({ from: oldDir, to: newDirPath }).reason, 'old_running');
  assert.equal(fs.existsSync(path.join(newDirPath, 'contacts.json')), false);
  fs.rmSync(path.join(oldDir, 'trava.json'));
  const cli = spawnSync(process.execPath, [path.join(ROOT, 'src', 'migrate.mjs'), '--from', oldDir, '--dir', newDirPath], { encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(cli.stdout, /Never run the courier with both folders/);
  assert.match(cli.stdout, /same login in two places/);
  assert.equal(migrate({ from: oldDir, to: newDirPath }).reason, 'target_exists');
  assert.equal(migrate({ from: oldDir, to: oldDir }).reason, 'same_dir');
});

/** Everything in a folder, with the content, to prove it did not change. */
const snapshot = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
  .map((e) => { const p = path.join(e.parentPath, e.name); return [path.relative(dir, p), fs.readFileSync(p, 'base64')]; }).sort((a, b) => (a[0] < b[0] ? -1 : 1));

test('numbers already stored stay the same: only the + is added, and what the old one read as Brazilian stays Brazilian', () => {
  oldData();
  writeJson(path.join(oldDir, 'contatos.json'), {
    envia_de: '(11) 93333-3333', avisos_para: '11900000000',
    conversas: { time: { tipo: 'grupo', id: '12345-1@g.us', projeto: 'demo', participantes: [{ apelido: 'rita', numero: OWNER, papel: 'dono' }, { apelido: 'ana', numero: '351900000000' }] },
      bia: { tipo: 'pessoa', numero: '+12000000000', projeto: 'demo' } },
  });
  const r = migrate({ from: oldDir, to: newDirPath });
  assert.equal(r.paired, true, 'the destination already confirmed goes on confirmed');
  const c = paths(newDirPath);
  const saved = readJson(c.contacts);
  assert.deepEqual([saved.send_from, saved.notify_to], [`+${ACCOUNT}`, `+${OWNER}`]);
  const list = readList(c.contacts);
  assert.deepEqual([list.reason, list.errors, list.owner], [undefined, [], 'rita']);
  assert.deepEqual(list.conversations.map((x) => x.participants.map((p) => p.number ?? x.number)), [[OWNER, '351900000000'], ['12000000000']]);
});

test('a destination changed and not confirmed in the old courier is not confirmed by the migration', () => {
  oldData();
  writeJson(path.join(oldDir, 'pareamento.json'), { sal: 'sal-antigo', destino: oldDigest('5511955555555'), criado: 1 });
  const r = migrate({ from: oldDir, to: newDirPath });
  assert.deepEqual([r.ok, r.paired, fs.existsSync(paths(newDirPath).pairing)], [true, false, false]);
});

test('crash halfway: nothing is put in place, the old folder is intact, and running again starts over', () => {
  oldData();
  const before = snapshot(oldDir);
  const work = `${newDirPath}.migrating`;
  assert.throws(() => migrate({ from: oldDir, to: newDirPath, beforeSwap: () => { throw new Error('power cut'); } }), /power cut/);
  assert.equal(fs.existsSync(path.join(newDirPath, 'contacts.json')), false);
  assert.equal(fs.existsSync(path.join(newDirPath, 'session')), false);
  assert.ok(fs.existsSync(path.join(work, 'session', 'login.db')));
  fs.writeFileSync(path.join(work, 'session', 'login.db'), 'half');
  fs.writeFileSync(path.join(work, 'session', 'stray.db'), 'from the first try');
  assert.equal(migrate({ from: oldDir, to: newDirPath }).ok, true);
  assert.equal(fs.readFileSync(path.join(newDirPath, 'session', 'login.db'), 'utf8'), 'banco de mentira');
  assert.deepEqual([path.join(newDirPath, 'session', 'stray.db'), work].map((p) => fs.existsSync(p)), [false, false]);
  assert.deepEqual(snapshot(oldDir), before);
});

test('a folder in the way that the migration did not create is not touched', () => {
  oldData();
  const work = `${newDirPath}.migrating`;
  fs.mkdirSync(work);
  fs.writeFileSync(path.join(work, 'mine.txt'), 'x');
  assert.equal(migrate({ from: oldDir, to: newDirPath }).reason, 'leftover');
  assert.equal(fs.readFileSync(path.join(work, 'mine.txt'), 'utf8'), 'x');
});

test('the old courier needs the stop mark: a dead process is not enough, neither before nor during the copy', () => {
  oldData();
  const mark = path.join(oldDir, 'desligado');
  fs.rmSync(mark);
  writeJson(path.join(oldDir, 'trava.json'), { pid: 2 ** 30, criada: 1, token: 'x' });
  assert.equal(migrate({ from: oldDir, to: newDirPath }).reason, 'old_not_stopped');
  fs.writeFileSync(mark, '');
  assert.equal(migrate({ from: oldDir, to: newDirPath, beforeSwap: () => fs.rmSync(mark) }).reason, 'old_not_stopped');
  assert.deepEqual([path.join(newDirPath, 'contacts.json'), `${newDirPath}.migrating`].map((p) => fs.existsSync(p)), [false, false], 'no spare copy of the login');
});

test('Windows folder seen from WSL: a lock left there refuses, because its process cannot be seen; without the lock, it goes', () => {
  oldData();
  const lock = path.join(oldDir, 'trava.json');
  writeJson(lock, { pid: 2 ** 30, criada: 1, token: 'x' });
  assert.equal(migrate({ from: oldDir, to: newDirPath, otherSide: () => true }).reason, 'old_unseen');
  fs.rmSync(lock);
  assert.equal(migrate({ from: oldDir, to: newDirPath, otherSide: () => true }).ok, true);
});

test('new folder with a login and no contacts.json is refused, with its login intact; settings alone are kept', () => {
  oldData();
  fs.mkdirSync(path.join(newDirPath, 'session'));
  fs.writeFileSync(path.join(newDirPath, 'session', 'login.db'), 'login of the new one');
  assert.equal(migrate({ from: oldDir, to: newDirPath }).reason, 'target_login');
  assert.equal(fs.readFileSync(path.join(newDirPath, 'session', 'login.db'), 'utf8'), 'login of the new one');
  fs.rmSync(path.join(newDirPath, 'session'), { recursive: true });
  fs.writeFileSync(path.join(newDirPath, 'notes.txt'), 'x');
  assert.equal(migrate({ from: oldDir, to: newDirPath }).reason, 'target_not_empty');
  fs.rmSync(path.join(newDirPath, 'notes.txt'));
  writeJson(path.join(newDirPath, 'config.json'), { language: 'pt-BR' });
  fs.writeFileSync(path.join(newDirPath, 'voice.env'), 'ELEVENLABS_VOICE=fake\n');
  const r = migrate({ from: oldDir, to: newDirPath });
  assert.equal(r.aside, `${newDirPath}.before-migration-1`);
  assert.equal(fs.readFileSync(path.join(newDirPath, 'voice.env'), 'utf8'), 'ELEVENLABS_VOICE=fake\n');
  assert.deepEqual(readJson(path.join(r.aside, 'config.json')), { language: 'pt-BR' });
  assert.deepEqual([readJson(path.join(newDirPath, 'config.json')).language, readJson(path.join(newDirPath, 'config.json')).dailyLimit], ['pt-BR', 20]);
});

test('refusals say what to do in the old program, in its own names', () => {
  oldData();
  const cli = () => spawnSync(process.execPath, [path.join(ROOT, 'src', 'migrate.mjs'), '--from', oldDir, '--dir', newDirPath], { encoding: 'utf8' }).stderr;
  for (const language of ['en', 'pt-BR']) {
    writeJson(path.join(newDirPath, 'config.json'), { language });
    writeJson(path.join(oldDir, 'trava.json'), { pid: process.pid, criada: Date.now(), token: 'x' });
    assert.match(cli(), /npm run desligar/);
    fs.rmSync(path.join(oldDir, 'trava.json'));
    fs.renameSync(path.join(oldDir, 'desligado'), path.join(oldDir, 'x'));
    assert.match(cli(), /npm run desligar/);
    fs.renameSync(path.join(oldDir, 'x'), path.join(oldDir, 'desligado'));
    fs.renameSync(path.join(oldDir, 'contatos.json'), path.join(oldDir, 'x'));
    assert.match(cli(), /contatos\.json/);
    fs.renameSync(path.join(oldDir, 'x'), path.join(oldDir, 'contatos.json'));
  }
});
