// const express = require('express');
// const { Pool } = require('pg');
// const cors = require('cors');

// const app = express();
// app.use(cors());
// app.use(express.json());

// const pool = new Pool({
//   host: '127.0.0.1',
//   port: 5432,
//   user: 'postgres',
//   password: 'postgres',
//   database: 'node_data3', // Ensure this matches your DB name
//   max: 10,
//   idleTimeoutMillis: 30000,
//   connectionTimeoutMillis: 10000
// });




// // ==========================================
// // GET ALL INDIVIDUAL VARIANTS (Treating each as a standalone product)
// // ==========================================
// app.get('/api/product-variants', async (req, res) => {
//   const { q, type, colour, unit, limit = 50, offset = 0 } = req.query;

//   const params = [];
//   const whereClauses = [];

//   // 1. Dynamic Filtering
//   if (q) {
//     params.push(`%${q}%`);
//     whereClauses.push(`(p.productname ILIKE $${params.length} OR p.description ILIKE $${params.length})`);
//   }
//   if (type) {
//     params.push(type);
//     whereClauses.push(`p.type = $${params.length}`);
//   }
//   if (colour) {
//     params.push(colour);
//     whereClauses.push(`COALESCE(v.color,'') ILIKE $${params.length}`);
//   }
//   if (unit) {
//     params.push(unit);
//     whereClauses.push(`COALESCE(v.unit,'') ILIKE $${params.length}`);
//   }

//   const whereSql = whereClauses.length ? `WHERE ${whereClauses.join(' AND ')}` : '';
  
//   // Pagination parameters
//   const lim = Number(limit);
//   const off = Number(offset);

//   const client = await pool.connect();
//   try {
//     // 2. Get Total Count (for pagination in frontend)
//     const countSql = `
//       SELECT COUNT(*)::int AS total
//       FROM product_variant v
//       JOIN products p ON p.productid = v.productid
//       ${whereSql}
//     `;
//     const totalRs = await client.query(countSql, params);
//     const total = totalRs.rows[0].total;

//     // 3. Get Flattened List of Variants
//     // This query joins Product + Variant to give a complete "Item" view
//     const listSql = `
//       SELECT
//         v.variantid,
//         p.productid    AS product_id,
//         p.productname  AS product_name,
//         p.category     AS category,
//         p.type         AS product_type,
//         v.color        AS colour,
//         v.unit         AS unit,
//         -- Optional: You can even fetch current stock here if needed
//         (SELECT quantity FROM stock s WHERE s.variantid = v.variantid) as current_stock
//       FROM product_variant v
//       JOIN products p ON p.productid = v.productid
//       ${whereSql}
//       ORDER BY p.productname ASC, v.variantid ASC
//       LIMIT $${params.length + 1} OFFSET $${params.length + 2}
//     `;

//     const listParams = [...params, lim, off];
//     const rs = await client.query(listSql, listParams);

//     res.json({
//       ok: true,
//       count: rs.rowCount,
//       total,
//       data: rs.rows
//     });

//   } catch (e) {
//     res.status(500).json({ ok: false, error: e.message });
//   } finally {
//     client.release();
//   }
// });

// // ==========================================
// // POST /api/production
// // ==========================================
// app.post('/api/production', async (req, res) => {
//   const { date: headerDate, products = [], remark: masterRemark } = req.body || {};

//   // 1. Basic Validation
//   if (!headerDate || !Array.isArray(products) || products.length === 0) {
//     return res.status(400).json({ error: 'date and products[] are required' });
//   }

//   const client = await pool.connect();
//   try {
//     await client.query('BEGIN');

//     // 2. Insert Header (Master Entry)
//     const hdr = await client.query(
//       `INSERT INTO production (productiondate, remarks)
//        VALUES ($1, $2)
//        RETURNING productionid`,
//       [headerDate, masterRemark || null]
//     );
//     const productionid = hdr.rows[0].productionid;

//     // 3. Process Line Items
//     for (const line of products) {
//       const lineDate = line.date || headerDate; 
      
//       // CHANGED: Use parseInt to ensure whole numbers (no decimals)
//       const qty = parseInt(line.quantity, 10) || 0;
      
//       const variantid = line.variant_id;
//       const weight = line.weight || null;
//       const lineRemark = line.remark || null;

//       if (!variantid || qty <= 0) {
//         throw new Error('Invalid variant_id or positive integer quantity required');
//       }

//       // A. Insert Production Item (Schema is now INTEGER)
//       await client.query(
//         `INSERT INTO productionitem 
//            (productionid, variantid, quantityproduced, weight, remarks)
//          VALUES ($1, $2, $3, $4, $5)`,
//         [productionid, variantid, qty, weight, lineRemark]
//       );

//       // B. Insert Ledger Entry
//       await client.query(
//         `INSERT INTO inventory_ledger 
//            (variantid, tx_type, tx_date, qty_delta, ref_table, ref_id, remarks)
//          VALUES ($1, 'PRODUCTION', $2, $3, 'production', $4, $5)`,
//         [variantid, lineDate, qty, productionid, lineRemark]
//       );

//       // C. Update Stock (Upsert)
//       await client.query(
//         `INSERT INTO stock (variantid, quantity, lastupdated)
//          VALUES ($1, $2, now())
//          ON CONFLICT (variantid) 
//          DO UPDATE SET 
//            quantity = stock.quantity + EXCLUDED.quantity,
//            lastupdated = now()`,
//         [variantid, qty]
//       );
//     }

//     // 4. FETCH FULL ENTRY (Response)
//     const entrySql = `
//       SELECT
//         p.productionid,
//         to_char(p.productiondate, 'YYYY-MM-DD') AS date,
//         p.remarks AS remark,
//         COALESCE(
//           (
//             SELECT jsonb_agg(
//               jsonb_build_object(
//                 'productionitemid', pi.productionitemid,
//                 'variantid',        pi.variantid,
//                 'product', jsonb_build_object(
//                    'id',   pr.productid,
//                    'name', pr.productname,
//                    'type', pr.type
//                 ),
//                 'weight',   pi.weight,
//                 'quantity', pi.quantityproduced,
//                 'remark',   pi.remarks,
//                 'createdat', to_char(pi.createdat, 'YYYY-MM-DD') 
//               )
//               ORDER BY pi.productionitemid
//             )
//             FROM productionitem pi
//             JOIN product_variant v ON v.variantid = pi.variantid
//             JOIN products pr ON pr.productid = v.productid
//             WHERE pi.productionid = p.productionid
//           ),
//           '[]'::jsonb
//         ) AS products
//       FROM production p
//       WHERE p.productionid = $1
//       LIMIT 1
//     `;
    
//     const entryRs = await client.query(entrySql, [productionid]);
//     const entry = entryRs.rows[0];

//     await client.query('COMMIT');

//     return res.status(201).json({ ok: true, productionid, data: entry });

//   } catch (e) {
//     await client.query('ROLLBACK');
//     console.error("Production Error:", e);
//     return res.status(500).json({ error: e.message });
//   } finally {
//     client.release();
//   }
// });

// // ==========================================
// // GET /api/production (List with Full Details)
// // ==========================================
// app.get('/api/production', async (req, res) => {
//   const { from, to, limit = 50, offset = 0 } = req.query;
  
//   // Default to a wide range if dates aren't provided
//   const d1 = from || '1900-01-01';
//   const d2 = to || '2100-12-31';

//   const sql = `
//     SELECT
//       p.productionid,
//       -- Format Master Date as YYYY-MM-DD
//       to_char(p.productiondate, 'YYYY-MM-DD') AS date,
//       p.remarks,
//       COALESCE(
//         (
//           SELECT jsonb_agg(
//             jsonb_build_object(
//               'productionitemid', pi.productionitemid,
//               'variantid',        pi.variantid,
//               'product', jsonb_build_object(
//                  'id',   pr.productid,
//                  'name', pr.productname,
//                  'type', pr.type
//               ),
//               'color',    v.color,
//               'unit',     v.unit,
//               'weight',   pi.weight,            -- Include Weight
//               'quantity', pi.quantityproduced,  -- Now an Integer
//               'remark',   pi.remarks,           -- Include Line Remark
//               -- Format Item Created Date as YYYY-MM-DD
//               'createdat', to_char(pi.createdat, 'YYYY-MM-DD') 
//             )
//             ORDER BY pi.productionitemid
//           )
//           FROM productionitem pi
//           JOIN product_variant v ON v.variantid = pi.variantid
//           JOIN products pr ON pr.productid = v.productid
//           WHERE pi.productionid = p.productionid
//         ),
//         '[]'::jsonb
//       ) AS items
//     FROM production p
//     WHERE p.productiondate BETWEEN $1 AND $2
//     ORDER BY p.productiondate DESC, p.productionid DESC
//     LIMIT $3 OFFSET $4
//   `;

//   const client = await pool.connect();
//   try {
//     const rs = await client.query(sql, [d1, d2, Number(limit), Number(offset)]);
//     res.json({ ok: true, count: rs.rowCount, data: rs.rows });
//   } catch (e) {
//     res.status(500).json({ error: e.message });
//   } finally {
//     client.release();
//   }
// });

// // ==========================================
// // 2. PURCHASES
// // ==========================================

// app.post('/api/purchases', async (req, res) => {
//   const { billno, date: headerDate, remark: masterRemark, products = [] } = req.body || {};

//   if (!billno || !headerDate || !products.length) {
//     return res.status(400).json({ error: 'billno, date and products[] are required' });
//   }

//   const client = await pool.connect();
//   try {
//     await client.query('BEGIN');

//     // 1. Insert Header
//     const hdr = await client.query(
//       `INSERT INTO purchase (billno, purchasedate, remarks)
//        VALUES ($1, $2, $3)
//        RETURNING purchaseid`,
//       [billno, headerDate, masterRemark || null]
//     );
//     const purchaseid = hdr.rows[0].purchaseid;

//     // 2. Process Items
//     for (const line of products) {
//       const qty = Number(line.quantity) || 0;
//       const variantid = line.variant_id;
//       const lineRemark = line.remark || null; // Capture line remark

//       if (!variantid || qty <= 0) throw new Error('Invalid Item Data');

//       [cite_start]// A. Insert Item (With Remarks restored) [cite: 23]
//       await client.query(
//         `INSERT INTO purchaseitem (purchaseid, variantid, quantitypurchased, remarks)
//          VALUES ($1, $2, $3, $4)`,
//         [purchaseid, variantid, qty, lineRemark]
//       );

//       // B. Ledger
//       await client.query(
//         `INSERT INTO inventory_ledger (variantid, tx_type, tx_date, qty_delta, ref_table, ref_id, remarks)
//          VALUES ($1, 'PURCHASE', $2, $3, 'purchase', $4, $5)`,
//         [variantid, headerDate, qty, purchaseid, lineRemark]
//       );

//       // C. Update 'stock' table (Simple Upsert)
//       await client.query(
//         `INSERT INTO stock (variantid, quantity, lastupdated)
//          VALUES ($1, $2, now())
//          ON CONFLICT (variantid) 
//          DO UPDATE SET 
//            quantity = stock.quantity + EXCLUDED.quantity,
//            lastupdated = now()`,
//         [variantid, qty]
//       );
//     }

//     await client.query('COMMIT');
//     return res.status(201).json({ ok: true, purchaseid });
//   } catch (e) {
//     await client.query('ROLLBACK');
//     if (e.code === '23505') return res.status(409).json({ error: 'Duplicate Bill No' });
//     return res.status(500).json({ error: e.message });
//   } finally {
//     client.release();
//   }
// });

// app.get('/api/purchases', async (req, res) => {
//     const { from, to, limit = 50, offset = 0 } = req.query;
//     const d1 = from || '1900-01-01';
//     const d2 = to || '2100-12-31';
  
//     const sql = `
//       SELECT
//         p.purchaseid,
//         to_char(p.purchasedate, 'DD-MM-YYYY') AS date,
//         p.billno,
//         p.remarks,
//         (
//           SELECT jsonb_agg(
//             jsonb_build_object(
//               'product_name', pr.productname,
//               'color', v.color,
//               'quantity', pi.quantitypurchased,
//               'remark', pi.remarks -- Return line remark
//             )
//           )
//           FROM purchaseitem pi
//           JOIN product_variant v ON v.variantid = pi.variantid
//           JOIN products pr ON pr.productid = v.productid
//           WHERE pi.purchaseid = p.purchaseid
//         ) AS items
//       FROM purchase p
//       WHERE p.purchasedate BETWEEN $1 AND $2
//       ORDER BY p.purchasedate DESC
//       LIMIT $3 OFFSET $4
//     `;
    
//     const client = await pool.connect();
//     try {
//         const rs = await client.query(sql, [d1, d2, limit, offset]);
//         res.json({ ok: true, data: rs.rows });
//     } catch (e) {
//         res.status(500).json({ error: e.message });
//     } finally {
//         client.release();
//     }
// });

// // ==========================================
// // 3. SALES
// // ==========================================

// app.post('/api/sales', async (req, res) => {
//   const { billno, date: headerDate, customer_name, remark: masterRemark, products = [] } = req.body || {};

//   if (!billno || !headerDate || !products.length) {
//     return res.status(400).json({ error: 'billno, date and products[] are required' });
//   }

//   const client = await pool.connect();
//   try {
//     await client.query('BEGIN');

//     const hdr = await client.query(
//       `INSERT INTO sales (billno, salesdate, customer_name, remarks)
//        VALUES ($1, $2, $3, $4)
//        RETURNING salesid`,
//       [billno, headerDate, customer_name || null, masterRemark || null]
//     );
//     const salesid = hdr.rows[0].salesid;

//     for (const line of products) {
//       const qty = Number(line.quantity) || 0;
//       const variantid = line.variant_id;

//       if (!variantid || qty <= 0) throw new Error('Invalid Item Data');

//       // A. Check Stock & Deduct
//       // Logic: Try to subtract qty from 'stock'. If quantity < requested, this fails (updates 0 rows).
//       const stockUpdate = await client.query(
//         `UPDATE stock 
//          SET quantity = quantity - $2, lastupdated = now()
//          WHERE variantid = $1 AND quantity >= $2`,
//         [variantid, qty]
//       );

//       if (stockUpdate.rowCount === 0) {
//         const curr = await client.query('SELECT quantity FROM stock WHERE variantid=$1', [variantid]);
//         const avail = curr.rows[0]?.quantity || 0;
//         throw new Error(`Insufficient stock for variant ${variantid}. Available: ${avail}, Requested: ${qty}`);
//       }

//       // B. Insert Item
//       await client.query(
//         `INSERT INTO salesitem (salesid, variantid, quantitysold)
//          VALUES ($1, $2, $3)`,
//         [salesid, variantid, qty]
//       );

//       // C. Ledger
//       await client.query(
//         `INSERT INTO inventory_ledger (variantid, tx_type, tx_date, qty_delta, ref_table, ref_id, remarks)
//          VALUES ($1, 'SALE', $2, $3, 'sales', $4, $5)`,
//         [variantid, headerDate, -qty, salesid, line.remark || null]
//       );
//     }

//     await client.query('COMMIT');
//     return res.status(201).json({ ok: true, salesid });
//   } catch (e) {
//     await client.query('ROLLBACK');
//     if (e.code === '23505') return res.status(409).json({ error: 'Duplicate Bill No' });
//     return res.status(500).json({ error: e.message });
//   } finally {
//     client.release();
//   }
// });

// app.get('/api/sales', async (req, res) => {
//     const { from, to, limit = 50, offset = 0 } = req.query;
//     const d1 = from || '1900-01-01';
//     const d2 = to || '2100-12-31';
  
//     const sql = `
//       SELECT
//         s.salesid,
//         to_char(s.salesdate, 'DD-MM-YYYY') AS date,
//         s.billno,
//         s.customer_name,
//         (
//           SELECT jsonb_agg(
//             jsonb_build_object(
//               'product_name', pr.productname,
//               'color', v.color,
//               'quantity', si.quantitysold
//             )
//           )
//           FROM salesitem si
//           JOIN product_variant v ON v.variantid = si.variantid
//           JOIN products pr ON pr.productid = v.productid
//           WHERE si.salesid = s.salesid
//         ) AS items
//       FROM sales s
//       WHERE s.salesdate BETWEEN $1 AND $2
//       ORDER BY s.salesdate DESC
//       LIMIT $3 OFFSET $4
//     `;
//     const client = await pool.connect();
//     try {
//         const rs = await client.query(sql, [d1, d2, limit, offset]);
//         res.json({ ok: true, data: rs.rows });
//     } catch (e) {
//         res.status(500).json({ error: e.message });
//     } finally {
//         client.release();
//     }
// });

// // ==========================================
// // 4. STOCK API (Using the 'stock' table)
// // ==========================================

// app.get('/api/stock', async (req, res) => {
//   const { q, limit = 50, offset = 0 } = req.query;
//   const params = [limit, offset];
//   let filter = '';

//   if (q) {
//     params.push(`%${q}%`);
//     filter = `AND (pr.productname ILIKE $3 OR v.color ILIKE $3)`;
//   }

//   // Simple query: Get Variant Info + Quantity from 'stock' table
//   const sql = `
//     SELECT 
//       v.variantid,
//       pr.productname,
//       v.color,
//       v.unit,
//       COALESCE(s.quantity, 0) as quantity, -- 's' refers to 'stock' table
//       s.lastupdated
//     FROM product_variant v
//     JOIN products pr ON pr.productid = v.productid
//     LEFT JOIN stock s ON s.variantid = v.variantid
//     WHERE 1=1 ${filter}
//     ORDER BY pr.productname ASC, v.variantid ASC
//     LIMIT $1 OFFSET $2
//   `;

//   const client = await pool.connect();
//   try {
//     const rs = await client.query(sql, params);
//     res.json({ ok: true, data: rs.rows });
//   } catch (e) {
//     res.status(500).json({ error: e.message });
//   } finally {
//     client.release();
//   }
// });

// app.get('/api/stock/widgets', async (req, res) => {
//   const client = await pool.connect();
//   try {
//     const stockSql = `
//       SELECT 
//         COUNT(*)::int as total_variants,
//         SUM(CASE WHEN quantity <= 0 THEN 1 ELSE 0 END)::int as out_of_stock
//       FROM stock
//     `;
//     const rs = await client.query(stockSql);
    
//     res.json({ 
//       ok: true, 
//       data: {
//         total_on_hand_variants: rs.rows[0].total_variants,
//         out_of_stock_variants: rs.rows[0].out_of_stock
//       }
//     });
//   } catch (e) {
//     res.status(500).json({ error: e.message });
//   } finally {
//     client.release();
//   }
// });

// // ==========================================
// // 5. PRODUCTS (Master Data)
// // ==========================================

// app.post('/api/products', async (req, res) => {
//     const { name, category, type, color, unit } = req.body;
//     const client = await pool.connect();
//     try {
//         await client.query('BEGIN');
//         const pRes = await client.query(
//             `INSERT INTO products (productname, category, type) VALUES ($1, $2, $3) RETURNING productid`, 
//             [name, category, type]
//         );
//         const vRes = await client.query(
//             `INSERT INTO product_variant (productid, color, unit) VALUES ($1, $2, $3) RETURNING variantid`,
//             [pRes.rows[0].productid, color, unit]
//         );
//         await client.query('COMMIT');
//         res.status(201).json({ ok: true, variantid: vRes.rows[0].variantid });
//     } catch(e) {
//         await client.query('ROLLBACK');
//         res.status(500).json({ error: e.message });
//     } finally { client.release(); }
// });

// app.get('/api/products', async (req, res) => {
//     const { q, limit = 50, offset = 0 } = req.query;
//     // (Optional) q filter logic would go here
//     const sql = `
//       SELECT pr.productid, pr.productname, pr.type, pr.category,
//              jsonb_agg(jsonb_build_object('id', v.variantid, 'color', v.color, 'unit', v.unit)) as variants
//       FROM products pr
//       LEFT JOIN product_variant v ON v.productid = pr.productid
//       GROUP BY pr.productid
//       ORDER BY pr.productname
//       LIMIT $1 OFFSET $2
//     `;
//     const client = await pool.connect();
//     try {
//         const rs = await client.query(sql, [limit, offset]);
//         res.json({ ok: true, data: rs.rows });
//     } catch (e) { res.status(500).json({ error: e.message }); } finally { client.release(); }
// });

// // Start Server
// const PORT = 3000;
// app.listen(PORT, () => console.log(`API running on http://localhost:${PORT}`));







const express = require('express');
const { Pool } = require('pg');
const cors = require('cors');

const app = express();
app.use(cors());
app.use(express.json());

const pool = new Pool({
  host: '127.0.0.1',
  port: 5432,
  user: 'postgres',
  password: 'postgres',
  database: 'node_data3', // Ensure this matches your DB name
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000
});

// ==========================================
// GET ALL INDIVIDUAL VARIANTS (Treating each as a standalone product)
// ==========================================
app.get('/api/product-variants', async (req, res) => {
  const { q, type, colour, unit, limit = 50, offset = 0 } = req.query;

  const params = [];
  const whereClauses = [];

  // 1. Dynamic Filtering
  if (q) {
    params.push(`%${q}%`);
    whereClauses.push(`(p.productname ILIKE $${params.length} OR p.description ILIKE $${params.length})`);
  }
  if (type) {
    params.push(type);
    whereClauses.push(`p.type = $${params.length}`);
  }
  if (colour) {
    params.push(colour);
    whereClauses.push(`COALESCE(v.color,'') ILIKE $${params.length}`);
  }
  if (unit) {
    params.push(unit);
    whereClauses.push(`COALESCE(v.unit,'') ILIKE $${params.length}`);
  }

  const whereSql = whereClauses.length ? `WHERE ${whereClauses.join(' AND ')}` : '';
  
  // Pagination parameters
  const lim = Number(limit);
  const off = Number(offset);

  const client = await pool.connect();
  try {
    // 2. Get Total Count (for pagination in frontend)
    const countSql = `
      SELECT COUNT(*)::int AS total
      FROM product_variant v
      JOIN products p ON p.productid = v.productid
      ${whereSql}
    `;
    const totalRs = await client.query(countSql, params);
    const total = totalRs.rows[0].total;

    // 3. Get Flattened List of Variants
    const listSql = `
      SELECT
        v.variantid,
        p.productid    AS product_id,
        p.productname  AS product_name,
        p.category     AS category,
        p.type         AS product_type,
        v.color        AS colour,
        v.unit         AS unit,
        (SELECT quantity FROM stock s WHERE s.variantid = v.variantid) as current_stock
      FROM product_variant v
      JOIN products p ON p.productid = v.productid
      ${whereSql}
      ORDER BY p.productname ASC, v.variantid ASC
      LIMIT $${params.length + 1} OFFSET $${params.length + 2}
    `;

    const listParams = [...params, lim, off];
    const rs = await client.query(listSql, listParams);

    res.json({
      ok: true,
      count: rs.rowCount,
      total,
      data: rs.rows
    });

  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  } finally {
    client.release();
  }
});

app.post('/api/production', async (req, res) => {
  const { date: headerDate, products = [], remark: masterRemark } = req.body || {};

  if (!headerDate || !Array.isArray(products) || products.length === 0) {
    return res.status(400).json({ error: 'date and products[] are required' });
  }

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // 1. Insert header
    const hdr = await client.query(
      `INSERT INTO production (productiondate, remarks)
       VALUES ($1, $2)
       RETURNING productionid`,
      [headerDate, masterRemark || null]
    );
    const productionid = hdr.rows[0].productionid;

    // 2. Insert items (triggers will update stock + ledger)
    for (const line of products) {
      const lineDate = line.date || headerDate;
      const qty = parseInt(line.quantity, 10) || 0;
      const variantid = line.variant_id;
      const weight = line.weight || null;
      const lineRemark = line.remark || null;

      if (!variantid || qty <= 0) {
        throw new Error('Invalid variant_id or positive integer quantity required');
      }

      await client.query(
        `INSERT INTO productionitem
           (productionid, variantid, quantityproduced, weight, remarks, manufacture_date)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [productionid, variantid, qty, weight, lineRemark, lineDate]
      );
    }

    // 3. Optional: return full entry (note manufacture_date)
    const entrySql = `
      SELECT 
        p.productionid,
        to_char(p.productiondate, 'YYYY-MM-DD') AS date,
        p.remarks AS remark,
        COALESCE(
          (
            SELECT jsonb_agg(
              jsonb_build_object(
                'productionitemid', pi.productionitemid,
                'variantid', pi.variantid,
                'product', jsonb_build_object(
                  'id', pr.productid,
                  'name', pr.productname,
                  'type', pr.type
                ),
                'color', v.color,
                'unit', v.unit,
                'weight', pi.weight,
                'quantity', pi.quantityproduced,
                'remark', pi.remarks,
                'manufacture_date', to_char(pi.manufacture_date, 'YYYY-MM-DD')
              )
              ORDER BY pi.productionitemid
            )
            FROM productionitem pi
            JOIN product_variant v ON v.variantid = pi.variantid
            JOIN products pr ON pr.productid = v.productid
            WHERE pi.productionid = p.productionid
          ),
          '[]'::jsonb
        ) AS products
      FROM production p
      WHERE p.productionid = $1
      LIMIT 1
    `;
    const entryRs = await client.query(entrySql, [productionid]);
    const entry = entryRs.rows[0];

    await client.query('COMMIT');
    return res.status(201).json({ ok: true, productionid, data: entry });
  } catch (e) {
    await client.query('ROLLBACK');
    console.error('Production Error:', e);
    return res.status(500).json({ error: e.message });
  } finally {
    client.release();
  }
});

// ==========================================
// GET ALL PRODUCTION ENTRIES (With Items)
// ==========================================
// ==========================================
// GET ALL PRODUCTION ENTRIES (Matching POST Response Format)
// ==========================================
app.get('/api/production', async (req, res) => {
  const { limit = 50, offset = 0 } = req.query;

  try {
    const sql = `
      SELECT 
        p.productionid,
        to_char(p.productiondate, 'YYYY-MM-DD') AS date,
        p.remarks AS remark,
        COALESCE(
          (
            SELECT jsonb_agg(
              jsonb_build_object(
                'productionitemid', pi.productionitemid,
                'variantid', pi.variantid,
                'quantity', pi.quantityproduced,
                'weight', pi.weight,
                'unit', v.unit,
                'color', v.color,
                'remark', pi.remarks,
                'manufacture_date', to_char(pi.manufacture_date, 'YYYY-MM-DD'),
                
                -- Nested 'product' object exactly like your POST response
                'product', jsonb_build_object(
                  'id', pr.productid,
                  'name', pr.productname,
                  'type', pr.type
                )
              )
              ORDER BY pi.productionitemid
            )
            FROM productionitem pi
            JOIN product_variant v ON v.variantid = pi.variantid
            JOIN products pr ON pr.productid = v.productid
            WHERE pi.productionid = p.productionid
          ),
          '[]'::jsonb
        ) AS products
      FROM production p
      ORDER BY p.productiondate DESC, p.productionid DESC
      LIMIT $1 OFFSET $2
    `;

    const result = await pool.query(sql, [limit, offset]);
    
    // Wrap it in { ok: true, data: [...] }
    res.json({ ok: true, data: result.rows });

  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message });
  }
});



// ==========================================
// 2. PURCHASES
// ==========================================
app.post('/api/purchases', async (req, res) => {
  const { billno, date: headerDate, remark: masterRemark, products = [] } = req.body || {};

  if (!billno || !headerDate || !products.length) {
    return res.status(400).json({ error: 'billno, date and products[] are required' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const hdr = await client.query(
      `INSERT INTO purchase (billno, purchasedate, remarks)
       VALUES ($1, $2, $3)
       RETURNING purchaseid`,
      [billno, headerDate, masterRemark || null]
    );
    const purchaseid = hdr.rows[0].purchaseid;

    for (const line of products) {
      const qty = Number(line.quantity) || 0;
      const variantid = line.variant_id;
      const lineRemark = line.remark || null;

      if (!variantid || qty <= 0) throw new Error('Invalid Item Data');

      await client.query(
        `INSERT INTO purchaseitem (purchaseid, variantid, quantitypurchased, remarks)
         VALUES ($1, $2, $3, $4)`,
        [purchaseid, variantid, qty, lineRemark]
      );

      await client.query(
        `INSERT INTO inventory_ledger (variantid, tx_type, tx_date, qty_delta, ref_table, ref_id, remarks)
         VALUES ($1, 'PURCHASE', $2, $3, 'purchase', $4, $5)`,
        [variantid, headerDate, qty, purchaseid, lineRemark]
      );

      await client.query(
        `INSERT INTO stock (variantid, quantity, lastupdated)
         VALUES ($1, $2, now())
         ON CONFLICT (variantid) 
         DO UPDATE SET 
           quantity = stock.quantity + EXCLUDED.quantity,
           lastupdated = now()`,
        [variantid, qty]
      );
    }

    await client.query('COMMIT');
    return res.status(201).json({ ok: true, purchaseid });
  } catch (e) {
    await client.query('ROLLBACK');
    if (e.code === '23505') return res.status(409).json({ error: 'Duplicate Bill No' });
    return res.status(500).json({ error: e.message });
  } finally {
    client.release();
  }
});

app.get('/api/purchases', async (req, res) => {
    const { from, to, limit = 50, offset = 0 } = req.query;
    const d1 = from || '1900-01-01';
    const d2 = to || '2100-12-31';
  
    const sql = `
      SELECT
        p.purchaseid,
        to_char(p.purchasedate, 'DD-MM-YYYY') AS date,
        p.billno,
        p.remarks,
        (
          SELECT jsonb_agg(
            jsonb_build_object(
              'product_name', pr.productname,
              'color', v.color,
              'quantity', pi.quantitypurchased,
              'remark', pi.remarks
            )
          )
          FROM purchaseitem pi
          JOIN product_variant v ON v.variantid = pi.variantid
          JOIN products pr ON pr.productid = v.productid
          WHERE pi.purchaseid = p.purchaseid
        ) AS items
      FROM purchase p
      WHERE p.purchasedate BETWEEN $1 AND $2
      ORDER BY p.purchasedate DESC
      LIMIT $3 OFFSET $4
    `;
    
    const client = await pool.connect();
    try {
        const rs = await client.query(sql, [d1, d2, limit, offset]);
        res.json({ ok: true, data: rs.rows });
    } catch (e) {
        res.status(500).json({ error: e.message });
    } finally {
        client.release();
    }
});

// ==========================================
// 3. SALES
// ==========================================
app.post('/api/sales', async (req, res) => {
  const { billno, date: headerDate, customer_name, remark: masterRemark, products = [] } = req.body || {};

  if (!billno || !headerDate || !products.length) {
    return res.status(400).json({ error: 'billno, date and products[] are required' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const hdr = await client.query(
      `INSERT INTO sales (billno, salesdate, customer_name, remarks)
       VALUES ($1, $2, $3, $4)
       RETURNING salesid`,
      [billno, headerDate, customer_name || null, masterRemark || null]
    );
    const salesid = hdr.rows[0].salesid;

    for (const line of products) {
      const qty = Number(line.quantity) || 0;
      const variantid = line.variant_id;

      if (!variantid || qty <= 0) throw new Error('Invalid Item Data');

      const stockUpdate = await client.query(
        `UPDATE stock 
         SET quantity = quantity - $2, lastupdated = now()
         WHERE variantid = $1 AND quantity >= $2`,
        [variantid, qty]
      );

      if (stockUpdate.rowCount === 0) {
        const curr = await client.query('SELECT quantity FROM stock WHERE variantid=$1', [variantid]);
        const avail = curr.rows[0]?.quantity || 0;
        throw new Error(`Insufficient stock for variant ${variantid}. Available: ${avail}, Requested: ${qty}`);
      }

      await client.query(
        `INSERT INTO salesitem (salesid, variantid, quantitysold)
         VALUES ($1, $2, $3)`,
        [salesid, variantid, qty]
      );

      await client.query(
        `INSERT INTO inventory_ledger (variantid, tx_type, tx_date, qty_delta, ref_table, ref_id, remarks)
         VALUES ($1, 'SALE', $2, $3, 'sales', $4, $5)`,
        [variantid, headerDate, -qty, salesid, line.remark || null]
      );
    }

    await client.query('COMMIT');
    return res.status(201).json({ ok: true, salesid });
  } catch (e) {
    await client.query('ROLLBACK');
    if (e.code === '23505') return res.status(409).json({ error: 'Duplicate Bill No' });
    return res.status(500).json({ error: e.message });
  } finally {
    client.release();
  }
});

app.get('/api/sales', async (req, res) => {
    const { from, to, limit = 50, offset = 0 } = req.query;
    const d1 = from || '1900-01-01';
    const d2 = to || '2100-12-31';
  
    const sql = `
      SELECT
        s.salesid,
        to_char(s.salesdate, 'DD-MM-YYYY') AS date,
        s.billno,
        s.customer_name,
        (
          SELECT jsonb_agg(
            jsonb_build_object(
              'product_name', pr.productname,
              'color', v.color,
              'quantity', si.quantitysold
            )
          )
          FROM salesitem si
          JOIN product_variant v ON v.variantid = si.variantid
          JOIN products pr ON pr.productid = v.productid
          WHERE si.salesid = s.salesid
        ) AS items
      FROM sales s
      WHERE s.salesdate BETWEEN $1 AND $2
      ORDER BY s.salesdate DESC
      LIMIT $3 OFFSET $4
    `;
    const client = await pool.connect();
    try {
        const rs = await client.query(sql, [d1, d2, limit, offset]);
        res.json({ ok: true, data: rs.rows });
    } catch (e) {
        res.status(500).json({ error: e.message });
    } finally {
        client.release();
    }
});

// ==========================================
// 4. STOCK API
// ==========================================
app.get('/api/stock', async (req, res) => {
  const { q, limit = 50, offset = 0 } = req.query;
  const params = [limit, offset];
  let filter = '';

  if (q) {
    params.push(`%${q}%`);
    filter = `AND (pr.productname ILIKE $3 OR v.color ILIKE $3)`;
  }

  const sql = `
    SELECT 
      v.variantid,
      pr.productname,
      v.color,
      v.unit,
      COALESCE(s.quantity, 0) as quantity,
      s.lastupdated
    FROM product_variant v
    JOIN products pr ON pr.productid = v.productid
    LEFT JOIN stock s ON s.variantid = v.variantid
    WHERE 1=1 ${filter}
    ORDER BY pr.productname ASC, v.variantid ASC
    LIMIT $1 OFFSET $2
  `;

  const client = await pool.connect();
  try {
    const rs = await client.query(sql, params);
    res.json({ ok: true, data: rs.rows });
  } catch (e) {
    res.status(500).json({ error: e.message });
  } finally {
    client.release();
  }
});

app.get('/api/stock/widgets', async (req, res) => {
  const client = await pool.connect();
  try {
    const stockSql = `
      SELECT 
        COUNT(*)::int as total_variants,
        SUM(CASE WHEN quantity <= 0 THEN 1 ELSE 0 END)::int as out_of_stock
      FROM stock
    `;
    const rs = await client.query(stockSql);
    
    res.json({ 
      ok: true, 
      data: {
        total_on_hand_variants: rs.rows[0].total_variants,
        out_of_stock_variants: rs.rows[0].out_of_stock
      }
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  } finally {
    client.release();
  }
});

// ==========================================
// 5. PRODUCTS
// ==========================================
app.post('/api/products', async (req, res) => {
    const { name, category, type, color, unit } = req.body;
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const pRes = await client.query(
            `INSERT INTO products (productname, category, type) VALUES ($1, $2, $3) RETURNING productid`, 
            [name, category, type]
        );
        const vRes = await client.query(
            `INSERT INTO product_variant (productid, color, unit) VALUES ($1, $2, $3) RETURNING variantid`,
            [pRes.rows[0].productid, color, unit]
        );
        await client.query('COMMIT');
        res.status(201).json({ ok: true, variantid: vRes.rows[0].variantid });
    } catch(e) {
        await client.query('ROLLBACK');
        res.status(500).json({ error: e.message });
    } finally { client.release(); }
});

app.get('/api/products', async (req, res) => {
    const { q, limit = 50, offset = 0 } = req.query;
    const sql = `
      SELECT pr.productid, pr.productname, pr.type, pr.category,
             jsonb_agg(jsonb_build_object('id', v.variantid, 'color', v.color, 'unit', v.unit)) as variants
      FROM products pr
      LEFT JOIN product_variant v ON v.productid = pr.productid
      GROUP BY pr.productid
      ORDER BY pr.productname
      LIMIT $1 OFFSET $2
    `;
    const client = await pool.connect();
    try {
        const rs = await client.query(sql, [limit, offset]);
        res.json({ ok: true, data: rs.rows });
    } catch (e) { res.status(500).json({ error: e.message }); } finally { client.release(); }
});

const PORT = 3000;
app.listen(PORT, () => console.log(`API running on http://localhost:${PORT}`));