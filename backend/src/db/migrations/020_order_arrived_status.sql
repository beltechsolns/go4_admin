ALTER TABLE customer_orders
  DROP CONSTRAINT IF EXISTS customer_orders_status_check;

ALTER TABLE customer_orders
  ADD CONSTRAINT customer_orders_status_check
  CHECK (status IN (
    'pending',
    'accepted',
    'picked_up',
    'in_transit',
    'arrived',
    'delivered',
    'cancelled'
  ));
