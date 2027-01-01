import { pool } from '../db/pool';

export interface ItemMovimentacao {
  id_produto: string;
  id_variavel?: string | null;
  quantidade: number;
  /** Nome e preço do cadastro são usados quando não informados. */
  nome_produto?: string;
  preco_unitario?: number;
  diminuir_estoque?: boolean;
  aumentar_estoque?: boolean;
  tipo?: 'venda' | 'entrada';
  descricao?: string | null;
}

/** Erro de regra de negócio, com o status e o corpo que a API deve responder. */
export class MovimentacaoError extends Error {
  constructor(public status: number, public corpo: { error: string; code: string; [campo: string]: unknown }) {
    super(corpo.error);
  }
}

/**
 * Registra vendas e entradas e ajusta o estoque em uma única transação: ou grava tudo, ou nada.
 * Os produtos ficam bloqueados até o fim, para duas vendas não levarem a mesma unidade.
 */
export async function registrarMovimentacoes(userId: string, itens: ItemMovimentacao[]): Promise<any[]> {
  for (const { id_produto, quantidade } of itens) {
    if (!Number.isInteger(quantidade) || quantidade <= 0) {
      throw new MovimentacaoError(400, {
        error: 'quantidade deve ser um número inteiro maior que zero',
        code: 'INVALID_QUANTITY',
        id_produto,
      });
    }
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Sempre na mesma ordem, para lotes simultâneos não travarem um ao outro
    const { rows } = await client.query(
      `SELECT id_produto, nome, preco, estoque, variaveis
       FROM produtos
       WHERE user_id = $1 AND id_produto = ANY($2)
       ORDER BY id_produto
       FOR UPDATE`,
      [userId, itens.map((i) => i.id_produto)]
    );
    const produtos = new Map(rows.map((p) => [p.id_produto as string, p]));
    const alterados = new Set<any>();
    const inseridas = [];

    for (const item of itens) {
      const { id_produto, quantidade } = item;
      const tipo = item.tipo || 'venda';
      const produto = produtos.get(id_produto);
      const variacao = item.id_variavel
        ? (produto?.variaveis ?? []).find((v: any) => v.id === item.id_variavel)
        : undefined;

      if (!produto || (item.id_variavel && !variacao)) {
        throw new MovimentacaoError(404, {
          error: 'Produto não encontrado',
          code: 'PRODUCT_NOT_FOUND',
          id_produto,
          id_variavel: item.id_variavel ?? undefined,
        });
      }

      const estoqueProprio =
        variacao && !variacao.usar_estoque_principal && typeof variacao.estoque === 'number';

      if (tipo === 'venda' && item.diminuir_estoque !== false) {
        const disponivel = estoqueProprio ? variacao.estoque : produto.estoque;
        if (quantidade > disponivel) {
          throw new MovimentacaoError(409, {
            error: 'Estoque insuficiente',
            code: 'INSUFFICIENT_STOCK',
            id_produto,
            id_variavel: item.id_variavel ?? undefined,
            estoque_disponivel: disponivel,
            quantidade_solicitada: quantidade,
          });
        }
        if (estoqueProprio) variacao.estoque -= quantidade;
        // Com estoque próprio na variação, o do produto é só um total e pode já estar zerado
        produto.estoque = Math.max(0, produto.estoque - quantidade);
        alterados.add(produto);
      } else if (tipo === 'entrada' && item.aumentar_estoque !== false) {
        if (estoqueProprio) variacao.estoque += quantidade;
        produto.estoque += quantidade;
        alterados.add(produto);
      }

      const preco = item.preco_unitario ?? Number(produto.preco);
      const venda = await client.query(
        `INSERT INTO vendas
          (user_id, id_produto, id_variavel, nome_produto, quantidade,
           preco_unitario, total, diminuir_estoque, tipo, descricao)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         RETURNING *`,
        [
          userId, id_produto, item.id_variavel ?? null, item.nome_produto ?? produto.nome, quantidade,
          preco, quantidade * preco, item.diminuir_estoque !== false, tipo, item.descricao ?? null,
        ]
      );
      inseridas.push(venda.rows[0]);
    }

    for (const p of alterados) {
      await client.query(
        'UPDATE produtos SET estoque = $1, variaveis = $2 WHERE id_produto = $3',
        [p.estoque, p.variaveis && JSON.stringify(p.variaveis), p.id_produto]
      );
    }

    await client.query('COMMIT');
    return inseridas;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
