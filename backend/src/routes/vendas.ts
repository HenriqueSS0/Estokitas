import { Router, Request, Response } from 'express';
import { query } from '../db/pool';
import { emitUpdate } from '../realtime';
import { MovimentacaoError, registrarMovimentacoes } from '../services/movimentacoes';

const router = Router();

// GET /api/vendas
router.get('/', async (req: Request, res: Response) => {
  const userId = req.user!.userId;
  try {
    const result = await query(
      `SELECT * FROM vendas WHERE user_id = $1 ORDER BY created_at DESC`,
      [userId]
    );
    return res.json(result.rows);
  } catch (err) {
    console.error('[Vendas] GET error:', err);
    return res.status(500).json({ error: 'Erro ao buscar vendas' });
  }
});

// POST /api/vendas — registrar uma venda
router.post('/', async (req: Request, res: Response) => {
  const userId = req.user!.userId;
  const {
    id_produto, id_variavel, nome_produto,
    quantidade, preco_unitario, diminuir_estoque,
    aumentar_estoque, tipo, descricao,
  } = req.body;

  if (!id_produto || !nome_produto || preco_unitario === undefined) {
    return res.status(400).json({ error: 'id_produto, nome_produto e preco_unitario são obrigatórios' });
  }

  try {
    const [venda] = await registrarMovimentacoes(userId, [{
      id_produto, id_variavel, nome_produto, preco_unitario,
      quantidade: quantidade ?? 1,
      diminuir_estoque, aumentar_estoque, tipo, descricao,
    }]);
    emitUpdate(userId, 'venda:created', venda);
    return res.status(201).json(venda);
  } catch (err) {
    if (err instanceof MovimentacaoError) return res.status(err.status).json(err.corpo);
    console.error('[Vendas] POST error:', err);
    return res.status(500).json({ error: 'Erro ao registrar venda' });
  }
});

// POST /api/vendas/batch — múltiplas vendas
router.post('/batch', async (req: Request, res: Response) => {
  const userId = req.user!.userId;
  const { vendas } = req.body;

  if (!Array.isArray(vendas) || vendas.length === 0) {
    return res.status(400).json({ error: 'Array de vendas é obrigatório' });
  }
  if (vendas.length > 100) {
    return res.status(400).json({ error: 'Máximo de 100 vendas por requisição' });
  }

  try {
    const inseridas = await registrarMovimentacoes(
      userId,
      vendas.map((v: any) => ({ ...v, quantidade: v.quantidade ?? 1 }))
    );
    inseridas.forEach((item) => emitUpdate(userId, 'venda:created', item));
    return res.status(201).json(inseridas);
  } catch (err) {
    if (err instanceof MovimentacaoError) return res.status(err.status).json(err.corpo);
    console.error('[Vendas] Batch error:', err);
    return res.status(500).json({ error: 'Erro ao registrar vendas' });
  }
});

export default router;
