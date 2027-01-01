import { pool, query } from '../../config/db.js';
import { resolveRiderId } from '../../helpers/riderHelper.js';
import { sendOrderStatusEmail } from '../../helpers/emailHelper.js';
import { notifyUser } from '../../helpers/notifyHelper.js';
import { haversineKm } from '../../helpers/geoHelper.js';

async function notifyOrderStatus(order, status) {
  try {
    const [{ rows: user }, { rows: items }] = await Promise.all([
      query('SELECT name, email FROM users WHERE id = $1', [order.user_id]),
      query('SELECT product_name, quantity, price FROM order_items WHERE order_id = $1', [order.id]),
    ]);
    if (!user.length || !user[0].email) return;
    order.items = items;
    await sendOrderStatusEmail({ to: user[0].email, name: user[0].name, order, status });
  } catch (err) {
    console.error(`[OrderEmail] ${status} notification failed:`, err.message);
  }
}

export const getDashboard = async (req, res, next) => {
  try {
    const riderId = await resolveRiderId(req.user.id);
    if (!riderId) return res.status(404).json({ success: false, message: 'Rider profile not found' });

    const [statusResult, activeOrders, completedToday, totalDelivered, today, week, month, allTime, availableCount, currentOrders, availableOrders] = await Promise.all([
      query("SELECT status FROM riders WHERE id = $1", [riderId]),
      query("SELECT COUNT(*) AS count FROM customer_orders WHERE rider_id = $1 AND status IN ('accepted','picked_up','in_transit','arrived')", [riderId]),
      query("SELECT COUNT(*) AS count FROM customer_orders WHERE rider_id = $1 AND status = 'delivered' AND created_at >= CURRENT_DATE", [riderId]),
      query("SELECT COUNT(*) AS count FROM customer_orders WHERE rider_id = $1 AND status = 'delivered'", [riderId]),
      query("SELECT COALESCE(SUM(total_price), 0) AS total FROM customer_orders WHERE rider_id = $1 AND status = 'delivered' AND created_at >= CURRENT_DATE", [riderId]),
      query("SELECT COALESCE(SUM(total_price), 0) AS total FROM customer_orders WHERE rider_id = $1 AND status = 'delivered' AND created_at >= NOW() - INTERVAL '7 days'", [riderId]),
      query("SELECT COALESCE(SUM(total_price), 0) AS total FROM customer_orders WHERE rider_id = $1 AND status = 'delivered' AND created_at >= NOW() - INTERVAL '30 days'", [riderId]),
      query("SELECT COALESCE(SUM(total_price), 0) AS total FROM customer_orders WHERE rider_id = $1 AND status = 'delivered'", [riderId]),
      query(`SELECT COUNT(DISTINCT COALESCE(delivery_group_id, CAST(id AS TEXT))) AS count FROM customer_orders WHERE status = 'pending'`, []),
      query(
        `SELECT co.id, co.order_name, co.total_price, co.delivery_address, co.status, co.created_at,
          u.name AS user_name, u.phone AS user_phone,
          (SELECT COUNT(*) FROM order_items oi WHERE oi.order_id = co.id) AS items_count
        FROM customer_orders co
        LEFT JOIN users u ON u.id = co.user_id
        WHERE co.rider_id = $1 AND co.status IN ('accepted','picked_up','in_transit','arrived')
        ORDER BY co.created_at DESC`, [riderId]
      ),
      // Available orders (not assigned to any rider)
      query(
        `WITH grouped AS (
          SELECT delivery_group_id, COUNT(*) AS order_count, SUM(total_price) AS total_price,
            MAX(delivery_address) AS delivery_address, MAX(delivery_lat) AS delivery_lat, MAX(delivery_lng) AS delivery_lng,
            MAX(user_id) AS user_id, MIN(created_at) AS created_at,
            array_agg(DISTINCT store_id) AS store_ids
          FROM customer_orders
          WHERE status = 'pending' AND delivery_group_id IS NOT NULL
          GROUP BY delivery_group_id
        ),
        singles AS (
          SELECT co.id, co.order_name, co.total_price, co.delivery_address, co.delivery_lat, co.delivery_lng,
            co.user_id, co.created_at, co.store_id, 1 AS order_count, ARRAY[co.store_id] AS store_ids
          FROM customer_orders co
          WHERE co.status = 'pending' AND co.delivery_group_id IS NULL
        )
        SELECT * FROM (
          SELECT g.delivery_group_id::TEXT AS id, 'Group #' || g.delivery_group_id AS order_name, g.total_price,
            g.delivery_address, g.delivery_lat, g.delivery_lng, g.user_id, g.created_at,
            g.store_ids, g.order_count, 'grouped' AS type
          FROM grouped g
          UNION ALL
          SELECT s.id::TEXT, s.order_name, s.total_price, s.delivery_address, s.delivery_lat, s.delivery_lng,
            s.user_id, s.created_at, s.store_ids, s.order_count, 'single' AS type
          FROM singles s
        ) combined
        ORDER BY created_at DESC LIMIT 10`, []
      ),
    ]);

    // Enrich current orders with store info
    for (const order of currentOrders.rows) {
      order.orderName = order.order_name;
      const { rows: storeRows } = await query(
        'SELECT name, latitude, longitude FROM stores WHERE id = (SELECT store_id FROM customer_orders WHERE id = $1)',
        [order.id]
      );
      if (storeRows.length) {
        order.store_name = storeRows[0].name;
        order.store_lat = storeRows[0].latitude;
        order.store_lng = storeRows[0].longitude;
      }
    }

    // Enrich available orders with store info
    for (const order of availableOrders.rows) {
      order.orderName = order.order_name;
      const { rows: stores } = await query(
        'SELECT id, name, location, latitude, longitude, phone FROM stores WHERE id = ANY($1)',
        [order.store_ids]
      );
      order.stores = stores;
      if (order.user_id) {
        const { rows: users } = await query('SELECT name, phone FROM users WHERE id = $1', [order.user_id]);
        if (users.length) {
          order.user_name = users[0].name;
          order.user_phone = users[0].phone;
        }
      }
    }

    res.json({
      success: true,
      data: {
        status: statusResult.rows[0]?.status || 'Offline',
        active_orders: parseInt(activeOrders.rows[0].count),
        completed_today: parseInt(completedToday.rows[0].count),
        total_deliveries: parseInt(totalDelivered.rows[0].count),
        available_orders_count: parseInt(availableCount.rows[0].count),
        earnings: {
          today: parseFloat(today.rows[0].total),
          this_week: parseFloat(week.rows[0].total),
          this_month: parseFloat(month.rows[0].total),
          total: parseFloat(allTime.rows[0].total),
        },
        current_orders: currentOrders.rows,
        available_orders: availableOrders.rows,
      },
    });
  } catch (err) { next(err); }
};

export const getEarnings = async (req, res, next) => {
  try {
    const riderId = await resolveRiderId(req.user.id);
    if (!riderId) return res.status(404).json({ success: false, message: 'Rider profile not found' });

    // Get all-time stats
    const [totalResult, todayResult, pendingResult, completedResult, totalOrdersResult] = await Promise.all([
      query("SELECT COALESCE(SUM(total_price), 0) AS total FROM customer_orders WHERE rider_id = $1 AND status = 'delivered'", [riderId]),
      query("SELECT COALESCE(SUM(total_price), 0) AS total FROM customer_orders WHERE rider_id = $1 AND status = 'delivered' AND created_at >= CURRENT_DATE", [riderId]),
      query("SELECT COALESCE(SUM(total_price), 0) AS total FROM customer_orders WHERE rider_id = $1 AND status = 'arrived'", [riderId]),
      query("SELECT COUNT(*) AS count FROM customer_orders WHERE rider_id = $1 AND status = 'delivered'", [riderId]),
      query("SELECT COUNT(*) AS count FROM customer_orders WHERE rider_id = $1", [riderId]),
    ]);

    // Get daily entries for the period
    const { period = 'month' } = req.query;
    let interval;
    if (period === 'week') interval = "INTERVAL '7 days'";
    else if (period === 'month') interval = "INTERVAL '30 days'";
    else if (period === 'today') interval = "INTERVAL '1 day'";
    else interval = "INTERVAL '30 days'";

    const { rows } = await query(
      `SELECT DATE(created_at) AS date, COUNT(*) AS orders, COALESCE(SUM(total_price), 0) AS earnings
       FROM customer_orders
       WHERE rider_id = $1 AND status = 'delivered' AND created_at >= NOW() - ${interval}
       GROUP BY DATE(created_at)
       ORDER BY date DESC`,
      [riderId]
    );

    res.json({
      success: true,
      data: {
        total_earnings: parseFloat(totalResult.rows[0].total),
        today_earnings: parseFloat(todayResult.rows[0].total),
        pending_earnings: parseFloat(pendingResult.rows[0].total),
        completed_orders: parseInt(completedResult.rows[0].count),
        total_orders: parseInt(totalOrdersResult.rows[0].count),
        entries: rows.map(r => ({
          date: r.date,
          orders: parseInt(r.orders),
          earnings: parseFloat(r.earnings),
        })),
      },
    });
  } catch (err) { next(err); }
};

export const updateStatus = async (req, res, next) => {
  try {
    const { status } = req.body;
    if (!['Online', 'Offline', 'Busy'].includes(status))
      return res.status(400).json({ success: false, message: 'Invalid status' });

    const riderId = await resolveRiderId(req.user.id);
    if (!riderId) return res.status(404).json({ success: false, message: 'Rider profile not found' });

    const { rows } = await query('UPDATE riders SET status = $1, updated_at = NOW() WHERE id = $2 RETURNING *', [status, riderId]);
    res.json({ success: true, data: rows[0] });
  } catch (err) { next(err); }
};

export const getAvailableOrders = async (req, res, next) => {
  try {
    const { page = 1, limit = 10 } = req.query;
    const offset = (parseInt(page) - 1) * parseInt(limit);

    // Get grouped deliveries (one row per group) + single orders
    const { rows } = await query(
      `WITH grouped AS (
        SELECT delivery_group_id, COUNT(*) AS order_count, SUM(total_price) AS total_price,
          MAX(delivery_address) AS delivery_address, MAX(delivery_lat) AS delivery_lat, MAX(delivery_lng) AS delivery_lng,
          MAX(user_id) AS user_id, MAX(notes) AS notes, MIN(created_at) AS created_at,
          array_agg(DISTINCT store_id) AS store_ids
        FROM customer_orders
        WHERE status = 'pending' AND delivery_group_id IS NOT NULL
        GROUP BY delivery_group_id
      ),
      singles AS (
        SELECT co.id, co.order_name, co.total_price, co.delivery_address, co.delivery_lat, co.delivery_lng,
          co.user_id, co.notes, co.created_at, co.store_id, 1 AS order_count, ARRAY[co.store_id] AS store_ids
        FROM customer_orders co
        WHERE co.status = 'pending' AND co.delivery_group_id IS NULL
      )
      SELECT * FROM (
        SELECT g.delivery_group_id::TEXT AS id, 'Group #' || g.delivery_group_id AS order_name, g.total_price,
          g.delivery_address, g.delivery_lat, g.delivery_lng, g.user_id, g.notes, g.created_at,
          g.store_ids, g.order_count, 'grouped' AS type
        FROM grouped g
        UNION ALL
        SELECT s.id::TEXT, s.order_name, s.total_price, s.delivery_address, s.delivery_lat, s.delivery_lng,
          s.user_id, s.notes, s.created_at, s.store_ids, s.order_count, 'single' AS type
        FROM singles s
      ) combined
      ORDER BY created_at DESC LIMIT $1 OFFSET $2`,
      [parseInt(limit), offset]
    );

    const totalResult = await query(
      `SELECT COUNT(DISTINCT delivery_group_id) + COUNT(*) FILTER (WHERE delivery_group_id IS NULL) AS total
       FROM customer_orders WHERE status = 'pending'`
    );
    const total = parseInt(totalResult.rows[0].total);

    // Enrich with store and user info
    for (const order of rows) {
      order.orderName = order.order_name;

      // Get store details
      const { rows: stores } = await query(
        'SELECT id, name, location, latitude, longitude, phone FROM stores WHERE id = ANY($1)',
        [order.store_ids]
      );
      order.stores = stores;

      // Get user details
      if (order.user_id) {
        const { rows: users } = await query('SELECT name, phone FROM users WHERE id = $1', [order.user_id]);
        if (users.length) {
          order.user_name = users[0].name;
          order.user_phone = users[0].phone;
        }
      }

      // Get items count
      if (order.type === 'grouped') {
        const { rows: itemCnt } = await query(
          `SELECT COUNT(*) AS items_count FROM order_items oi
           JOIN customer_orders co ON co.id = oi.order_id
           WHERE co.delivery_group_id = $1`,
          [order.id]
        );
        order.items_count = parseInt(itemCnt[0].items_count);
        // Fetch items for the whole delivery group
        const { rows: items } = await query(
          `SELECT oi.product_id, oi.product_name, oi.quantity, oi.price
           FROM order_items oi
           JOIN customer_orders co ON co.id = oi.order_id
           WHERE co.delivery_group_id = $1
           ORDER BY oi.id LIMIT 50`,
          [order.id]
        );
        order.items = items;
      } else {
        const { rows: itemCnt } = await query(
          'SELECT COUNT(*) AS items_count FROM order_items WHERE order_id = $1',
          [order.id]
        );
        order.items_count = parseInt(itemCnt[0].items_count);
        // Fetch items for this single order
        const { rows: items } = await query(
          'SELECT product_id, product_name, quantity, price FROM order_items WHERE order_id = $1 ORDER BY id LIMIT 50',
          [order.id]
        );
        order.items = items;
      }
    }

    res.json({
      success: true,
      data: rows,
      pagination: { total, page: parseInt(page), limit: parseInt(limit), pages: Math.ceil(total / parseInt(limit)) },
    });
  } catch (err) { next(err); }
};

export const getActiveOrders = async (req, res, next) => {
  try {
    const riderId = await resolveRiderId(req.user.id);
    if (!riderId) return res.status(404).json({ success: false, message: 'Rider profile not found' });

    const { rows } = await query(
      `SELECT co.id, co.order_name, co.total_price, co.delivery_address, co.delivery_lat, co.delivery_lng,
        co.pickup_address, co.pickup_sequence, co.delivery_group_id, co.store_id, co.notes, co.status, co.created_at, co.updated_at,
        s.name AS store_name, s.location AS store_location, s.latitude AS store_lat, s.longitude AS store_lng,
        u.name AS user_name, u.phone AS user_phone,
        (SELECT COUNT(*) FROM order_items oi WHERE oi.order_id = co.id) AS items_count,
        COALESCE((SELECT JSON_AGG(JSON_BUILD_OBJECT(
          'id', oi.id, 'product_id', oi.product_id, 'product_name', oi.product_name,
          'quantity', oi.quantity, 'price', oi.price, 'product_image', oi.product_image
        ) ORDER BY oi.id) FROM order_items oi WHERE oi.order_id = co.id), '[]'::json) AS items
      FROM customer_orders co
      LEFT JOIN users u ON u.id = co.user_id
      LEFT JOIN stores s ON s.id = co.store_id
      WHERE co.rider_id = $1 AND co.status IN ('accepted','picked_up','in_transit','arrived')
      ORDER BY co.created_at DESC, co.delivery_group_id, co.pickup_sequence NULLS LAST`,
      [riderId]
    );

    // Each non-NULL delivery_group_id represents one checkout. Historical rows
    // without a group ID stay independent and receive a response-only ID.
    const deliveries = new Map();
    for (const order of rows) {
      const isLegacy = order.delivery_group_id == null;
      const deliveryId = isLegacy
        ? `legacy-order-${order.id}`
        : String(order.delivery_group_id);

      if (!deliveries.has(deliveryId)) {
        deliveries.set(deliveryId, {
          id: deliveryId,
          delivery_group_id: isLegacy ? null : order.delivery_group_id,
          type: 'delivery_group',
          order_name: isLegacy ? order.order_name : 'Customer delivery',
          delivery_address: order.delivery_address,
          delivery_lat: order.delivery_lat,
          delivery_lng: order.delivery_lng,
          user_name: order.user_name,
          user_phone: order.user_phone,
          created_at: order.created_at,
          store_orders: [],
        });
      }

      deliveries.get(deliveryId).store_orders.push({
        id: order.id,
        order_name: order.order_name,
        store_id: order.store_id,
        store_name: order.store_name,
        store_location: order.store_location,
        store_lat: order.store_lat,
        store_lng: order.store_lng,
        pickup_address: order.pickup_address,
        pickup_sequence: order.pickup_sequence,
        delivery_group_id: order.delivery_group_id,
        status: order.status,
        total_price: order.total_price,
        notes: order.notes,
        created_at: order.created_at,
        updated_at: order.updated_at,
        items_count: Number(order.items_count),
        items: order.items,
      });
    }

    const data = [...deliveries.values()];
    for (const delivery of data) {
      delivery.store_orders.sort((a, b) => {
        if (a.pickup_sequence == null && b.pickup_sequence != null) return 1;
        if (a.pickup_sequence != null && b.pickup_sequence == null) return -1;
        if (a.pickup_sequence != null && b.pickup_sequence != null && a.pickup_sequence !== b.pickup_sequence) {
          return a.pickup_sequence - b.pickup_sequence;
        }
        return Number(a.id) - Number(b.id);
      });

      // customer_orders.total_price is DECIMAL(10,2). Sum as integer cents so
      // grouping does not introduce binary floating-point rounding artifacts.
      const totalCents = delivery.store_orders.reduce((sum, child) => {
        const amount = String(child.total_price ?? '0');
        const [whole = '0', fraction = ''] = amount.split('.');
        const cents = BigInt(whole) * 100n + BigInt((fraction + '00').slice(0, 2));
        return sum + cents;
      }, 0n);
      delivery.total_price = `${totalCents / 100n}.${String(totalCents % 100n).padStart(2, '0')}`;
      delivery.total_store_orders = delivery.store_orders.length;
      const pickupCompletedStatuses = new Set([
        'picked_up',
        'in_transit',
        'arrived',
        'delivered',
      ]);
      delivery.picked_up_count = delivery.store_orders.filter(
        order => pickupCompletedStatuses.has(order.status)
      ).length;
      delivery.remaining_pickup_count = delivery.total_store_orders - delivery.picked_up_count;
      delivery.orderName = delivery.order_name;
    }

    res.json({ success: true, data });
  } catch (err) { next(err); }
};

export const getCompletedOrders = async (req, res, next) => {
  try {
    const riderId = await resolveRiderId(req.user.id);
    if (!riderId) return res.status(404).json({ success: false, message: 'Rider profile not found' });

    const { page = 1, limit = 10 } = req.query;
    const offset = (parseInt(page) - 1) * parseInt(limit);
    const count = await query("SELECT COUNT(*) AS total FROM customer_orders WHERE rider_id = $1 AND status = 'delivered'", [riderId]);
    const total = parseInt(count.rows[0].total);

    const { rows } = await query(
      `SELECT co.id, co.order_name, co.total_price, co.delivery_address, co.pickup_address, co.notes, co.status, co.created_at,
        u.name AS user_name, u.phone AS user_phone,
        (SELECT COUNT(*) FROM order_items oi WHERE oi.order_id = co.id) AS items_count
      FROM customer_orders co
      LEFT JOIN users u ON u.id = co.user_id
      WHERE co.rider_id = $1 AND co.status = $2
      ORDER BY co.created_at DESC LIMIT $3 OFFSET $4`,
      [riderId, 'delivered', parseInt(limit), offset]
    );

    for (const order of rows) {
      order.orderName = order.order_name;
    }

    res.json({
      success: true,
      data: rows,
      pagination: { total, page: parseInt(page), limit: parseInt(limit), pages: Math.ceil(total / parseInt(limit)) },
    });
  } catch (err) { next(err); }
};

export const getRiderOrderById = async (req, res, next) => {
  try {
    const { rows: [order] } = await query(
      `SELECT co.*, s.name AS store_name, s.location AS store_location, s.latitude AS store_lat, s.longitude AS store_lng, s.phone AS store_phone
      FROM customer_orders co
      LEFT JOIN stores s ON s.id = co.store_id
      WHERE co.id = $1`,
      [req.params.id]
    );
    if (!order) return res.status(404).json({ success: false, message: 'Order not found' });

    const { rows: items } = await query('SELECT * FROM order_items WHERE order_id = $1', [order.id]);
    order.items = items;
    order.orderName = order.order_name;
    order.items_count = items.length;

    res.json({ success: true, data: order });
  } catch (err) { next(err); }
};

export const rejectOrder = async (req, res, next) => {
  try {
    const riderId = await resolveRiderId(req.user.id);
    if (!riderId) return res.status(404).json({ success: false, message: 'Rider profile not found' });

    const { rows } = await query(
      "SELECT * FROM customer_orders WHERE id = $1 AND status = 'pending'",
      [req.params.id]
    );
    if (!rows.length) return res.status(400).json({ success: false, message: 'Order not available' });

    // Rider simply doesn't accept - order stays pending for other riders
    res.json({ success: true, message: 'Order rejected', data: { id: rows[0].id, status: 'pending' } });
  } catch (err) { next(err); }
};

export const acceptOrder = async (req, res, next) => {
  let client;
  try {
    const riderId = await resolveRiderId(req.user.id);
    if (!riderId) return res.status(404).json({ success: false, message: 'Rider profile not found' });

    const rawOrderId = String(req.params.id || '').trim();
    const numericCandidate = Number.parseInt(rawOrderId, 10);
    const isNumericId = rawOrderId !== '' && !Number.isNaN(numericCandidate) && String(numericCandidate) === rawOrderId;
    const requestedFirstStoreId = req.body?.first_pickup_store_id;

    // Lock the complete checkout group and accept it as one delivery job. The
    // transaction prevents another rider from taking only part of the group.
    client = await pool.connect();
    await client.query('BEGIN');

    let groupId = rawOrderId;
    if (isNumericId) {
      const { rows: targetRows } = await client.query(
        'SELECT delivery_group_id FROM customer_orders WHERE id = $1',
        [numericCandidate]
      );
      if (!targetRows.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ success: false, message: 'Order not found' });
      }
      groupId = targetRows[0].delivery_group_id;
    }

    const selectSql = isNumericId && !groupId
      ? 'SELECT * FROM customer_orders WHERE id = $1 ORDER BY id FOR UPDATE'
      : 'SELECT * FROM customer_orders WHERE delivery_group_id = $1 ORDER BY id FOR UPDATE';
    const selectValue = isNumericId && !groupId ? numericCandidate : groupId;
    const { rows: lockedOrders } = await client.query(selectSql, [selectValue]);

    if (!lockedOrders.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, message: 'Order group not found' });
    }
    if (lockedOrders.some(order => order.status !== 'pending')) {
      await client.query('ROLLBACK');
      return res.status(409).json({ success: false, message: 'This delivery is no longer available' });
    }

    const firstOrder = lockedOrders[0];
    const sameDestination = lockedOrders.every(order =>
      order.user_id === firstOrder.user_id &&
      order.delivery_address === firstOrder.delivery_address &&
      String(order.delivery_lat ?? '') === String(firstOrder.delivery_lat ?? '') &&
      String(order.delivery_lng ?? '') === String(firstOrder.delivery_lng ?? '')
    );
    if (!sameDestination) {
      await client.query('ROLLBACK');
      return res.status(409).json({ success: false, message: 'Orders in this delivery group do not share one customer destination' });
    }

    const storeIds = [...new Set(lockedOrders.map(order => order.store_id))];
    const selectedStoreId = requestedFirstStoreId == null || requestedFirstStoreId === ''
      ? null
      : Number(requestedFirstStoreId);
    if (selectedStoreId != null && (!Number.isInteger(selectedStoreId) || !storeIds.includes(selectedStoreId))) {
      await client.query('ROLLBACK');
      return res.status(400).json({ success: false, message: 'first_pickup_store_id must belong to this delivery' });
    }

    const { rows: acceptedOrders } = await client.query(
      "UPDATE customer_orders SET status = 'accepted', rider_id = $1, pickup_sequence = array_position($3::int[], store_id), updated_at = NOW() WHERE id = ANY($2::int[]) AND status = 'pending' RETURNING *",
      [riderId, lockedOrders.map(order => order.id), selectedStoreId == null
        ? storeIds
        : [selectedStoreId, ...storeIds.filter(id => id !== selectedStoreId)]]
    );
    if (acceptedOrders.length !== lockedOrders.length) {
      await client.query('ROLLBACK');
      return res.status(409).json({ success: false, message: 'Delivery could not be accepted as a complete group' });
    }
    await client.query('COMMIT');

    // Build pickup route from store locations
    const { rows: stores } = await query(
      'SELECT id, name, location, latitude, longitude FROM stores WHERE id = ANY($1)',
      [storeIds]
    );

    const pickupStops = acceptedOrders.map(o => {
      const store = stores.find(s => s.id === o.store_id);
      return {
        order_id: o.id,
        order_name: o.order_name,
        store_id: o.store_id,
        store_name: store?.name || 'Restaurant',
        store_location: store?.location || o.pickup_address,
        store_lat: store?.latitude,
        store_lng: store?.longitude,
      };
    });

    // The driver-selected store leads the route. Keep the other store stops
    // afterward in their existing order; navigation can optimize the remainder.
    if (selectedStoreId != null) {
      pickupStops.sort((a, b) => Number(b.store_id === selectedStoreId) - Number(a.store_id === selectedStoreId));
    }

    // Notify customer
    const acceptedFirstOrder = acceptedOrders[0];
    if (acceptedFirstOrder.user_id) {
      const { rows: rider } = await query('SELECT full_name FROM riders WHERE id = $1', [riderId]);
      const countText = acceptedOrders.length > 1
        ? `all ${acceptedOrders.length} orders from your delivery`
        : `your order "${firstOrder.order_name}"`;
      notifyUser(firstOrder.user_id, {
        title: 'Rider Accepted',
        message: `${rider[0]?.full_name || 'A rider'} has accepted ${countText}.`,
        pushBody: `Your order is accepted by ${rider[0]?.full_name || 'a rider'}.`,
        data: { type: 'order_status', order_id: acceptedFirstOrder.id, status: 'accepted' },
      });
    }

    res.json({
      success: true,
      data: {
        orders: acceptedOrders.map(o => ({ id: o.id, order_name: o.order_name, store_id: o.store_id, status: o.status })),
        pickup_stops: pickupStops,
        delivery_address: acceptedFirstOrder.delivery_address,
        delivery_lat: acceptedFirstOrder.delivery_lat,
        delivery_lng: acceptedFirstOrder.delivery_lng,
        first_pickup_store_id: selectedStoreId ?? pickupStops[0]?.store_id ?? null,
        is_grouped: !!acceptedFirstOrder.delivery_group_id,
      },
    });
  } catch (err) {
    if (client) {
      try { await client.query('ROLLBACK'); } catch (_) {}
    }
    next(err);
  } finally {
    client?.release();
  }
};

export const startDelivery = async (req, res, next) => {
  try {
    const riderId = await resolveRiderId(req.user.id);
    if (!riderId) return res.status(404).json({ success: false, message: 'Rider profile not found' });

    const { rows } = await query(
      "SELECT * FROM customer_orders WHERE id = $1 AND rider_id = $2",
      [req.params.id, riderId]
    );
    if (!rows.length) return res.status(400).json({ success: false, message: 'Order not found' });

    const order = rows[0];

    if (order.delivery_group_id) {
      const { rows: groupOrders } = await query(
        'SELECT status FROM customer_orders WHERE delivery_group_id = $1 AND rider_id = $2',
        [order.delivery_group_id, riderId]
      );
      if (!groupOrders.length || groupOrders.some(item => item.status !== 'picked_up')) {
        return res.status(409).json({
          success: false,
          message: 'Pick up every store order in this delivery before starting the customer dropoff',
        });
      }

      // All store pickups are complete, so move the whole delivery group
      // toward its single customer dropoff together.
      await query(
        "UPDATE customer_orders SET status = 'in_transit', updated_at = NOW() WHERE delivery_group_id = $1 AND rider_id = $2 AND status = 'picked_up'",
        [order.delivery_group_id, riderId]
      );
    } else {
      await query(
        "UPDATE customer_orders SET status = 'in_transit', updated_at = NOW() WHERE id = $1 AND rider_id = $2 AND status = 'picked_up'",
        [req.params.id, riderId]
      );
    }

    if (order.user_id) {
      notifyUser(order.user_id, {
        title: 'Out for Delivery',
        message: `Your order "${order.order_name}" is on the way!`,
        data: { type: 'order_status', order_id: order.id, status: 'in_transit' },
      });
    }

    order.orderName = order.order_name;
    res.json({ success: true, data: order });
  } catch (err) { next(err); }
};

export const pickupOrder = async (req, res, next) => {
  try {
    const riderId = await resolveRiderId(req.user.id);
    if (!riderId) return res.status(404).json({ success: false, message: 'Rider profile not found' });

    const { rows } = await query(
      "SELECT * FROM customer_orders WHERE id = $1 AND rider_id = $2",
      [req.params.id, riderId]
    );
    if (!rows.length) return res.status(400).json({ success: false, message: 'Order not found' });

    const order = rows[0];
    if (order.status !== 'accepted')
      return res.status(400).json({ success: false, message: 'Order must be accepted before pickup' });

    // Each store has its own order row inside a multi-store delivery group.
    // Mark only this store as picked up; the app repeats this for each stop.
    await query(
      "UPDATE customer_orders SET status = 'picked_up', updated_at = NOW() WHERE id = $1 AND rider_id = $2 AND status = 'accepted'",
      [order.id, riderId]
    );

    if (order.user_id) {
      const { rows: stores } = await query(
        'SELECT s.name FROM stores s WHERE s.id = $1',
        [order.store_id]
      );
      const storeName = stores.length ? stores[0].name : 'the restaurant';
      notifyUser(order.user_id, {
        title: 'Order Picked Up',
        message: `Rider has picked up your order from ${storeName}.`,
        data: { type: 'order_status', order_id: order.id, status: 'picked_up' },
      });
    }

    order.orderName = order.order_name;
    res.json({ success: true, data: order });
  } catch (err) { next(err); }
};

export const completeDelivery = async (req, res, next) => {
  try {
    const riderId = await resolveRiderId(req.user.id);
    if (!riderId) return res.status(404).json({ success: false, message: 'Rider profile not found' });

    const { rows } = await query(
      "SELECT * FROM customer_orders WHERE id = $1 AND rider_id = $2",
      [req.params.id, riderId]
    );
    if (!rows.length) return res.status(400).json({ success: false, message: 'Order not found' });

    const order = rows[0];
    if (order.status !== 'in_transit')
      return res.status(400).json({ success: false, message: 'Order must be in transit to complete' });

    if (order.delivery_group_id) {
      await query(
        "UPDATE customer_orders SET status = 'arrived', updated_at = NOW() WHERE delivery_group_id = $1 AND rider_id = $2 AND status = 'in_transit'",
        [order.delivery_group_id, riderId]
      );
    } else {
      await query(
        "UPDATE customer_orders SET status = 'arrived', updated_at = NOW() WHERE id = $1",
        [req.params.id]
      );
    }

    if (order.user_id) {
      notifyUser(order.user_id, {
        title: 'Rider Arrived',
        message: `Your rider has arrived at your location for "${order.order_name}". Please confirm receipt.`,
        data: { type: 'order_status', order_id: order.id, status: 'arrived' },
      });

      try {
        const { rows: user } = await query('SELECT name, email FROM users WHERE id = $1', [order.user_id]);
        if (user.length && user[0].email) {
          await sendOrderStatusEmail({ to: user[0].email, name: user[0].name, order, status: 'arrived' });
        }
      } catch (e) {
        console.error('[OrderEmail] Arrived notification failed:', e.message);
      }
    }

    order.orderName = order.order_name;
    res.json({ success: true, message: 'Delivery completed', data: order });
  } catch (err) { next(err); }
};

export const arriveOrder = async (req, res, next) => {
  try {
    const riderId = await resolveRiderId(req.user.id);
    if (!riderId) return res.status(404).json({ success: false, message: 'Rider profile not found' });

    const { rows } = await query(
      "SELECT * FROM customer_orders WHERE id = $1 AND rider_id = $2",
      [req.params.id, riderId]
    );
    if (!rows.length) return res.status(400).json({ success: false, message: 'Order not found' });

    const order = rows[0];
    if (order.status !== 'in_transit')
      return res.status(400).json({ success: false, message: 'Order must be in transit to mark as arrived' });

    if (order.delivery_group_id) {
      await query(
        "UPDATE customer_orders SET status = 'arrived', updated_at = NOW() WHERE delivery_group_id = $1 AND rider_id = $2 AND status = 'in_transit'",
        [order.delivery_group_id, riderId]
      );
    } else {
      await query(
        "UPDATE customer_orders SET status = 'arrived', updated_at = NOW() WHERE id = $1",
        [req.params.id]
      );
    }

    if (order.user_id) {
      notifyUser(order.user_id, {
        title: 'Rider Arrived',
        message: `Your rider has arrived at your location for "${order.order_name}". Please confirm receipt.`,
        data: { type: 'order_status', order_id: order.id, status: 'arrived' },
      });

      try {
        const { rows: user } = await query('SELECT name, email FROM users WHERE id = $1', [order.user_id]);
        if (user.length && user[0].email) {
          await sendOrderStatusEmail({ to: user[0].email, name: user[0].name, order, status: 'arrived' });
        }
      } catch (e) {
        console.error('[OrderEmail] Arrived notification failed:', e.message);
      }
    }

    order.orderName = order.order_name;
    res.json({ success: true, message: 'Marked as arrived', data: order });
  } catch (err) { next(err); }
};

export const updateLocation = async (req, res, next) => {
  try {
    const { latitude, longitude } = req.body;

    let riderId = await resolveRiderId(req.user.id);

    if (!riderId) {
      const { rows: user } = await query('SELECT name, phone FROM users WHERE id = $1', [req.user.id]);
      if (!user.length) return res.status(404).json({ success: false, message: 'User not found' });
      const { rows: created } = await query(
        'INSERT INTO riders (full_name, phone, user_id, current_lat, current_lng, status) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *',
        [user[0].name, user[0].phone, req.user.id, latitude, longitude, 'Online']
      );
      return res.status(201).json({ success: true, data: created[0] });
    }

    const { rows } = await query(
      'UPDATE riders SET current_lat = $1, current_lng = $2, updated_at = NOW() WHERE id = $3 RETURNING *',
      [latitude, longitude, riderId]
    );

    // Check if rider is near customer (within 50m) for active orders → auto-complete
    const { rows: activeOrders } = await query(
      "SELECT id, user_id, order_name, delivery_lat, delivery_lng, delivery_group_id FROM customer_orders WHERE rider_id = $1 AND status = 'in_transit'",
      [riderId]
    );

    for (const order of activeOrders) {
      if (order.delivery_lat && order.delivery_lng) {
        const distance = haversineKm(
          parseFloat(latitude),
          parseFloat(longitude),
          parseFloat(order.delivery_lat),
          parseFloat(order.delivery_lng)
        );

        if (distance !== null && distance <= 0.05) {
          if (order.delivery_group_id) {
            // Arrive ALL orders in the group
            await query(
              "UPDATE customer_orders SET status = 'arrived', updated_at = NOW() WHERE delivery_group_id = $1 AND rider_id = $2 AND status = 'in_transit'",
              [order.delivery_group_id, riderId]
            );
          } else {
            await query(
              "UPDATE customer_orders SET status = 'arrived', updated_at = NOW() WHERE id = $1",
              [order.id]
            );
          }

          notifyUser(order.user_id, {
            title: 'Rider Arrived',
            message: `Your rider has arrived at your location for "${order.order_name}". Please confirm receipt.`,
            data: { type: 'order_status', order_id: order.id, status: 'arrived' },
          });

          try {
            const { rows: user } = await query('SELECT name, email FROM users WHERE id = $1', [order.user_id]);
            if (user.length && user[0].email) {
              await sendOrderStatusEmail({ to: user[0].email, name: user[0].name, order, status: 'arrived' });
            }
          } catch (e) {
            console.error('[OrderEmail] Arrived notification failed:', e.message);
          }
        }
      }
    }

    res.json({ success: true, data: rows[0] });
  } catch (err) { next(err); }
};
