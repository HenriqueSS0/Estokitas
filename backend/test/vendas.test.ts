import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { Ambiente, subirAmbiente } from './ambiente';

let amb: Ambiente;
let usuario: { id: string; cookie: string };
let chave: string;

before(async () => {
  amb = await subirAmbiente();
  usuario = await amb.criarUsuario();
  const r = await amb.chamar('POST', '/api/conta/api-key', { cookie: usuario.cookie });
  chave = r.corpo.keysecret;
});
after(() => amb?.encerrar());
beforeEach(() => amb.db.query('TRUNCATE vendas, produtos'));

const vender = (itens: any[]) =>
  amb.chamar('POST', '/api/vendas/batch', { cookie: usuario.cookie }, {
    vendas: itens.map((i) => ({ nome_produto: 'Camiseta', preco_unitario: 10, ...i })),
  });
const estoque = async (id: string) =>
  (await amb.db.query('SELECT estoque, variaveis FROM produtos WHERE id_produto = $1', [id])).rows[0];
const totalVendas = async () =>
  (await amb.db.query('SELECT count(*)::int AS n FROM vendas')).rows[0].n;

test('venda com estoque suficiente baixa a quantidade vendida', async () => {
  const id = await amb.criarProduto(usuario.id, 5);
  const r = await vender([{ id_produto: id, quantidade: 3 }]);
  assert.equal(r.status, 201);
  assert.equal((await estoque(id)).estoque, 2);
  assert.equal(await totalVendas(), 1);
});

test('venda maior que o estoque é recusada com 409 e não grava nada', async () => {
  const id = await amb.criarProduto(usuario.id, 3);
  const r = await vender([{ id_produto: id, quantidade: 5 }]);
  assert.equal(r.status, 409);
  assert.equal(r.corpo.code, 'INSUFFICIENT_STOCK');
  assert.equal(r.corpo.id_produto, id);
  assert.equal(r.corpo.estoque_disponivel, 3);
  assert.equal(r.corpo.quantidade_solicitada, 5);
  assert.equal((await estoque(id)).estoque, 3);
  assert.equal(await totalVendas(), 0);
});

test('um item sem estoque desfaz o lote inteiro', async () => {
  const a = await amb.criarProduto(usuario.id, 10);
  const b = await amb.criarProduto(usuario.id, 1);
  const r = await vender([{ id_produto: a, quantidade: 2 }, { id_produto: b, quantidade: 2 }]);
  assert.equal(r.status, 409);
  assert.equal((await estoque(a)).estoque, 10);
  assert.equal(await totalVendas(), 0);
});

test('o mesmo produto repetido no lote soma as quantidades', async () => {
  const id = await amb.criarProduto(usuario.id, 3);
  const r = await vender([{ id_produto: id, quantidade: 2 }, { id_produto: id, quantidade: 2 }]);
  assert.equal(r.status, 409);
  assert.equal((await estoque(id)).estoque, 3);
});

test('dez vendas ao mesmo tempo da última unidade: só uma passa', async () => {
  const id = await amb.criarProduto(usuario.id, 1);
  const rs = await Promise.all(Array.from({ length: 10 }, () => vender([{ id_produto: id, quantidade: 1 }])));
  assert.deepEqual(rs.map((r) => r.status).sort(), [201, ...Array(9).fill(409)]);
  assert.equal((await estoque(id)).estoque, 0);
  assert.equal(await totalVendas(), 1);
});

test('lotes simultâneos com produtos em ordem trocada não travam um ao outro', async () => {
  const a = await amb.criarProduto(usuario.id, 100);
  const b = await amb.criarProduto(usuario.id, 100);
  const rs = await Promise.all(Array.from({ length: 16 }, (_, i) =>
    vender((i % 2 ? [a, b] : [b, a]).map((id_produto) => ({ id_produto, quantidade: 1 })))));
  assert.deepEqual(rs.map((r) => r.status), Array(16).fill(201));
  assert.equal((await estoque(a)).estoque, 84);
  assert.equal((await estoque(b)).estoque, 84);
});

test('variação com estoque próprio vale pelo estoque dela, mesmo com o produto zerado', async () => {
  const id = await amb.criarProduto(usuario.id, 0, [{ id: 'azul', nome: 'Azul', estoque: 4 }]);
  const ok = await vender([{ id_produto: id, id_variavel: 'azul', quantidade: 3 }]);
  assert.equal(ok.status, 201);
  assert.equal((await estoque(id)).variaveis[0].estoque, 1);
  const falta = await vender([{ id_produto: id, id_variavel: 'azul', quantidade: 2 }]);
  assert.equal(falta.status, 409);
  assert.equal(falta.corpo.estoque_disponivel, 1);
  assert.equal((await estoque(id)).variaveis[0].estoque, 1);
});

test('variação que usa o estoque principal é limitada pelo produto', async () => {
  const id = await amb.criarProduto(usuario.id, 2, [{ id: 'azul', nome: 'Azul', usar_estoque_principal: true }]);
  const r = await vender([{ id_produto: id, id_variavel: 'azul', quantidade: 3 }]);
  assert.equal(r.status, 409);
  assert.equal(r.corpo.estoque_disponivel, 2);
});

test('quantidade negativa, zero ou quebrada é recusada com 400', async () => {
  const id = await amb.criarProduto(usuario.id, 5);
  for (const quantidade of [-3, 0, 1.5, '2']) {
    const r = await vender([{ id_produto: id, quantidade }]);
    assert.equal(r.status, 400, `quantidade ${quantidade}`);
  }
  assert.equal((await estoque(id)).estoque, 5);
  assert.equal(await totalVendas(), 0);
});

test('produto de outra conta responde 404 e não é alterado', async () => {
  const outro = await amb.criarUsuario();
  const id = await amb.criarProduto(outro.id, 5);
  const r = await vender([{ id_produto: id, quantidade: 1 }]);
  assert.equal(r.status, 404);
  assert.equal(r.corpo.code, 'PRODUCT_NOT_FOUND');
  assert.equal((await estoque(id)).estoque, 5);
  assert.equal(await totalVendas(), 0);
});

test('venda marcada para não baixar estoque continua permitida', async () => {
  const id = await amb.criarProduto(usuario.id, 0);
  const r = await vender([{ id_produto: id, quantidade: 2, diminuir_estoque: false }]);
  assert.equal(r.status, 201);
  assert.equal((await estoque(id)).estoque, 0);
});

test('entrada soma no produto e na variação', async () => {
  const id = await amb.criarProduto(usuario.id, 1, [{ id: 'azul', nome: 'Azul', estoque: 1 }]);
  const r = await vender([{ id_produto: id, id_variavel: 'azul', quantidade: 4, tipo: 'entrada', diminuir_estoque: false }]);
  assert.equal(r.status, 201);
  const p = await estoque(id);
  assert.equal(p.estoque, 5);
  assert.equal(p.variaveis[0].estoque, 5);
});

test('venda avulsa também é recusada sem estoque', async () => {
  const id = await amb.criarProduto(usuario.id, 1);
  const r = await amb.chamar('POST', '/api/vendas', { cookie: usuario.cookie },
    { id_produto: id, nome_produto: 'Camiseta', preco_unitario: 10, quantidade: 2 });
  assert.equal(r.status, 409);
  assert.equal(await totalVendas(), 0);
});

test('API pública recusa venda sem estoque com 409', async () => {
  const id = await amb.criarProduto(usuario.id, 1);
  const r = await amb.chamar('PATCH', '/api/v1/estoque', { 'x-keysecret': chave },
    { produtos: [{ id_produto: id, quantidade: 2 }] });
  assert.equal(r.status, 409);
  assert.equal(r.corpo.code, 'INSUFFICIENT_STOCK');
  assert.equal((await estoque(id)).estoque, 1);
  assert.equal(await totalVendas(), 0);
});

test('API pública usa o preço do cadastro', async () => {
  const id = await amb.criarProduto(usuario.id, 5);
  const r = await amb.chamar('PATCH', '/api/v1/estoque', { 'x-keysecret': chave },
    { produtos: [{ id_produto: id, quantidade: 2 }], descricao: 'PDV' });
  assert.equal(r.status, 200);
  assert.equal(r.corpo.success, true);
  assert.equal(Number(r.corpo.vendas[0].total), 20);
  assert.equal(r.corpo.vendas[0].descricao, 'PDV');
  assert.equal((await estoque(id)).estoque, 3);
});
