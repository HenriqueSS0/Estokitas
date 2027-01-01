-- A chave de API deixa de ser guardada em texto puro.
-- Fica só o SHA-256 (para conferir) e o final da chave (para a pessoa reconhecer).
-- As chaves em uso continuam valendo.

ALTER TABLE api_keys ADD COLUMN keysecret_hash TEXT;
ALTER TABLE api_keys ADD COLUMN key_hint TEXT;

UPDATE api_keys
SET keysecret_hash = encode(digest(keysecret, 'sha256'), 'hex'),
    key_hint = right(keysecret, 4);

ALTER TABLE api_keys ALTER COLUMN keysecret_hash SET NOT NULL;
ALTER TABLE api_keys ALTER COLUMN key_hint SET NOT NULL;
ALTER TABLE api_keys ADD CONSTRAINT api_keys_keysecret_hash_key UNIQUE (keysecret_hash);

ALTER TABLE api_keys DROP COLUMN keysecret;
ALTER TABLE api_keys DROP COLUMN keysecret_encrypted;

-- Cópias da chave que ficavam em cada venda e produto
ALTER TABLE vendas DROP COLUMN keysecret;
ALTER TABLE produtos DROP COLUMN keysecret;
