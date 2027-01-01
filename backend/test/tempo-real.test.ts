import { after, afterEach, before, test } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { io, Socket } from 'socket.io-client';
import { Ambiente, FRONTEND_URL, JWT_SECRET, subirAmbiente } from './ambiente';

let amb: Ambiente;
let vitima: { id: string; cookie: string };
let outro: { id: string; cookie: string };
const abertos: Socket[] = [];

before(async () => {
  amb = await subirAmbiente();
  vitima = await amb.criarUsuario();
  outro = await amb.criarUsuario();
});
after(() => amb?.encerrar());
afterEach(() => { abertos.splice(0).forEach((s) => s.disconnect()); });

function conectar(cookie?: string, query?: Record<string, string>) {
  const s = io(amb.url, {
    query, transports: ['websocket'], reconnection: false, forceNew: true,
    extraHeaders: cookie ? { cookie } : undefined,
  });
  abertos.push(s);
  return new Promise<Socket>((ok, erro) => { s.once('connect', () => ok(s)); s.once('connect_error', erro); });
}
function eventos(s: Socket) {
  const lista: string[] = [];
  s.onAny((nome) => lista.push(nome));
  return lista;
}
const criarProduto = (cookie: string) =>
  amb.chamar('POST', '/api/produtos', { cookie }, { nome: 'Caneca', preco: 5, preco_venda: 5, estoque: 1 });
const esperar = () => new Promise((r) => setTimeout(r, 400));

test('sem login a conexão é recusada', async () => {
  await assert.rejects(conectar(undefined, { userId: vitima.id }));
});

test('token falso ou vencido é recusado', async () => {
  const falso = jwt.sign({ userId: vitima.id }, 'outro-segredo');
  const vencido = jwt.sign({ userId: vitima.id }, JWT_SECRET, { expiresIn: -10 });
  await assert.rejects(conectar(`token=${falso}`, { userId: vitima.id }));
  await assert.rejects(conectar(`token=${vencido}`, { userId: vitima.id }));
});

test('informar o id de outra pessoa não entrega os eventos dela', async () => {
  const lista = eventos(await conectar(outro.cookie, { userId: vitima.id }));
  assert.equal((await criarProduto(vitima.cookie)).status, 201);
  await esperar();
  assert.deepEqual(lista, []);
});

test('duas abas da mesma pessoa recebem, e fechar uma não cala a outra', async () => {
  const a = await conectar(vitima.cookie, { userId: vitima.id });
  const b = await conectar(vitima.cookie, { userId: vitima.id });
  const [la, lb] = [eventos(a), eventos(b)];
  await criarProduto(vitima.cookie);
  await esperar();
  assert.deepEqual([la, lb], [['produto:created'], ['produto:created']]);
  b.disconnect();
  await esperar();
  await criarProduto(vitima.cookie);
  await esperar();
  assert.equal(la.length, 2);
});

test('o navegador pode mandar o cookie a partir do endereço do site', async () => {
  const r = await fetch(`${amb.url}/socket.io/?EIO=4&transport=polling`, { headers: { origin: FRONTEND_URL } });
  await r.text();
  assert.equal(r.headers.get('access-control-allow-origin'), FRONTEND_URL);
  assert.equal(r.headers.get('access-control-allow-credentials'), 'true');
});
