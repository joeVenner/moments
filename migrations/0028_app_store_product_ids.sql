-- The products as they exist in App Store Connect (created 2026-11-30).
-- Apple's ids carry a `moments.` prefix and can never be renamed or reused,
-- so they live here and the rest of the schema keeps its own ids.
UPDATE products SET app_store_product_id = 'moments.host_50' WHERE id = 'host_50';
UPDATE products SET app_store_product_id = 'moments.host_150' WHERE id = 'host_150';
UPDATE products SET app_store_product_id = 'moments.host_300' WHERE id = 'host_300';
UPDATE products SET app_store_product_id = 'moments.host_600' WHERE id = 'host_600';
UPDATE products SET app_store_product_id = 'moments.extra_event' WHERE id = 'extra_event';
