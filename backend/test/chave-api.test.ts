import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Ambiente, subirAmbiente } from './ambiente';

const CHAVE_ANTIGA = `lk_${'a'.repeat(20)}_${'b'.repeat(20)}_${'c'.repeat(20)}`;
let amb: Ambiente;
let usuario: { id: string; cookie: string };

// Começa com um banco da versão anterior, que guardava a chave em texto puro.
before(async () => {
  amb = await subirAmbiente({
    antesDaApi: async (db) => {
      await db.query(fs.readFileSync(path.join(__dirname, '../src/db/migrations/001_init.sql'), 'utf-8'));
      const u = await db.query(`INSERT INTO users (email, password_hash) VALUES ('antiga@teste.local', 'x') RETURNING id`);
      await db.query('INSERT INTO api_keys (user_id, keysecret, keysecret_encrypted) VALUES ($1, $2, $3)', [u.rows[0].id, CHAVE_ANTIGA, 'cifrada']);
      await db.query(
        `INSERT INTO vendas (user_id, id_produto, nome_produto, preco_unitario, total, keysecret) VALUES ($1, 'p', 'P', 1, 1, $2)`,
        [u.rows[0].id, CHAVE_ANTIGA]
      );
    },
  });
  usuario = await amb.criarUsuario();
});
after(() => amb?.encerrar());

const listar = (chave: string) => amb.chamar('GET', '/api/v1/produtos', { 'x-keysecret': chave });
const gerar = () => amb.chamar('POST', '/api/conta/api-key', { cookie: usuario.cookie });

/** Procura um texto em todas as linhas de todas as tabelas. */
async function bancoContem(texto: string) {
  const { rows } = await amb.db.query(`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`);
  for (const { tablename } of rows) {
    const r = await amb.db.query(`SELECT 1 FROM "${tablename}" t WHERE t::text LIKE '%' || $1 || '%' LIMIT 1`, [texto]);
    if (r.rowCount) return tablename as string;
  }
  return null;
}

test('a chave antiga continua funcionando depois da atualização', async () => {
  assert.equal((await listar(CHAVE_ANTIGA)).status, 200);
});

test('a chave antiga não fica mais em texto puro em nenhuma tabela', async () => {
  assert.equal(await bancoContem(CHAVE_ANTIGA), null);
});

test('a chave nova funciona e não fica em texto puro, nem depois de uma venda', async () => {
  const { status, corpo } = await gerar();
  assert.equal(status, 201);
  const id = await amb.criarProduto(usuario.id, 5);
  const venda = await amb.chamar('PATCH', '/api/v1/estoque', { 'x-keysecret': corpo.keysecret },
    { produtos: [{ id_produto: id, quantidade: 1 }] });
  assert.equal(venda.status, 200);
  assert.equal(await bancoContem(corpo.keysecret), null);
});

test('a chave completa só aparece na hora de gerar', async () => {
  const { corpo } = await gerar();
  const conta = await amb.chamar('GET', '/api/conta', { cookie: usuario.cookie });
  assert.equal(conta.status, 200);
  assert.ok(!JSON.stringify(conta.corpo).includes(corpo.keysecret));
  assert.equal(conta.corpo.apiKey.key_hint, corpo.keysecret.slice(-4));
});

test('gerar outra chave desliga a anterior', async () => {
  const primeira = (await gerar()).corpo.keysecret;
  const segunda = (await gerar()).corpo.keysecret;
  assert.equal((await listar(primeira)).status, 401);
  assert.equal((await listar(segunda)).status, 200);
});

test('conta nova começa sem chave', async () => {
  const novo = await amb.criarUsuario();
  const conta = await amb.chamar('GET', '/api/conta', { cookie: novo.cookie });
  assert.equal(conta.corpo.apiKey, null);
});

test('religar a API não estraga as chaves', async () => {
  const { corpo } = await gerar();
  await amb.reiniciarApi();
  assert.equal((await listar(corpo.keysecret)).status, 200);
});
