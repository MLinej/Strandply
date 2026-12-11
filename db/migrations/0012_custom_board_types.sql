-- A sample product can have a custom board type besides the standard ones (BOARD_TYPES in
-- api/src/contracts/sampletrack.ts), so the fixed list is no longer enforced here; the API checks it is 1–40 characters.
ALTER TABLE st_products DROP CONSTRAINT st_products_board_type_check;
ALTER TABLE st_products ADD CONSTRAINT st_products_board_type_check CHECK (length(btrim(board_type)) BETWEEN 1 AND 40);
