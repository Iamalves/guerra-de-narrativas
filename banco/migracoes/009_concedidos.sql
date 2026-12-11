-- estorno (2026-12-11): personagens que o "Pacote Completo" deu de graça, para tirar de volta se a compra for estornada
ALTER TABLE compras ADD COLUMN concedidos JSONB NULL;
