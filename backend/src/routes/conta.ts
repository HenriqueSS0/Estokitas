import { Router, Request, Response } from 'express';
import { query } from '../db/pool';
import { generateKeysecret, hashKeysecret } from '../utils/keysecret';

const router = Router();

// GET /api/conta
router.get('/', async (req: Request, res: Response) => {
  const userId = req.user!.userId;
  try {
    const contaResult = await query(
      'SELECT id, user_id, subscribed, created_at FROM contas WHERE user_id = $1',
      [userId]
    );

    const apiKeyResult = await query(
      `SELECT id, user_id, key_hint, created_at, last_used_at, is_active, last_rotated_at
       FROM api_keys WHERE user_id = $1 AND is_active = true
       LIMIT 1`,
      [userId]
    );

    return res.json({
      conta: contaResult.rows[0] ?? null,
      apiKey: apiKeyResult.rows[0] ?? null,
    });
  } catch (err) {
    console.error('[Conta] GET error:', err);
    return res.status(500).json({ error: 'Erro ao buscar conta' });
  }
});

// POST /api/conta/api-key — gerar nova keysecret (ou rotacionar).
// É a única resposta com a chave completa: o banco guarda só o hash.
router.post('/api-key', async (req: Request, res: Response) => {
  const userId = req.user!.userId;
  try {
    // Revogar antigas
    await query(
      'UPDATE api_keys SET is_active = false WHERE user_id = $1',
      [userId]
    );

    const keysecret = generateKeysecret();

    const result = await query(
      `INSERT INTO api_keys (user_id, keysecret_hash, key_hint, last_rotated_at)
       VALUES ($1, $2, $3, NOW())
       RETURNING id, user_id, key_hint, created_at, last_used_at, is_active, last_rotated_at`,
      [userId, hashKeysecret(keysecret), keysecret.slice(-4)]
    );

    return res.status(201).json({ ...result.rows[0], keysecret });
  } catch (err) {
    console.error('[Conta] POST api-key error:', err);
    return res.status(500).json({ error: 'Erro ao gerar API key' });
  }
});

// DELETE /api/conta/api-key — revogar keysecret
router.delete('/api-key', async (req: Request, res: Response) => {
  const userId = req.user!.userId;
  try {
    await query(
      'UPDATE api_keys SET is_active = false WHERE user_id = $1',
      [userId]
    );
    return res.json({ success: true, message: 'API key revogada com sucesso' });
  } catch (err) {
    console.error('[Conta] DELETE api-key error:', err);
    return res.status(500).json({ error: 'Erro ao revogar API key' });
  }
});

export default router;
