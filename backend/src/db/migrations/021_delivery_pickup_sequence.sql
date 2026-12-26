ALTER TABLE customer_orders
  ADD COLUMN IF NOT EXISTS pickup_sequence INTEGER;

CREATE INDEX IF NOT EXISTS idx_customer_orders_rider_group_pickup
  ON customer_orders (rider_id, delivery_group_id, pickup_sequence);
