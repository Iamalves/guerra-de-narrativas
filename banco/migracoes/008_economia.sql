-- contra trapaça no progresso (igual ao backend PHP): quanto crédito de ganho jogando a conta ainda tem e desde quando.
-- O servidor limita o F$ ganho jogando e tira heróis exclusivos não comprados (backend/src/economia.ts).
ALTER TABLE progresso ADD COLUMN janela_inicio TIMESTAMPTZ NULL, ADD COLUMN ganho_janela INTEGER NOT NULL DEFAULT 0;
