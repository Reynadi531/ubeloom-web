/**
 * Server-only logic of the Kasir (POS) screen behind the server fns in `./cashier`.
 *
 * A Kasir sale is a walk-in purchase: it is paid in full and handed over at the counter,
 * so it is stored as a pickup order without a slot, already `paid` and `picked_up`. It
 * draws from the batch's product capacity like any other order.
 */
import { batch, order, orderEvent, orderItem, paymentAttempt } from "@web-kwu/db/schema/shop";
import { and, desc, eq, gte, inArray, ne, sql } from "drizzle-orm";

import { formatRupiah } from "@/lib/format";
import { CASH_PAYMENT_METHOD, generateInvoiceNumber } from "@/lib/orders";
import { productCoverUrl } from "@/lib/product-images";
import { getShopSettings } from "@/lib/settings.server";
import { db } from "@/services";

import type { CashierSaleData } from "./cashier";
import {
  OrderError,
  isUniqueViolation,
  mergeQuantities,
  orderedQuantities,
  priceLines,
} from "./orders.server";

/** Batch statuses the Kasir may sell from: open pre-orders, or leftovers of a closed batch. */
const SELLABLE_STATUSES = ["open", "closed"] as const;

const WALK_IN_NAME = "Pelanggan kasir";

const DAY_MS = 24 * 60 * 60 * 1000;
/** WIB is UTC+7 all year. */
const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;

/** Midnight WIB of the current day. */
const startOfTodayWib = (now = Date.now()) =>
  new Date(Math.floor((now + WIB_OFFSET_MS) / DAY_MS) * DAY_MS - WIB_OFFSET_MS);

/** The open batch if any, otherwise the most recently opened closed batch. */
async function getCashierBatch() {
  const [found] = await db
    .select()
    .from(batch)
    .where(inArray(batch.status, [...SELLABLE_STATUSES]))
    .orderBy(sql`${batch.status} = 'open' desc`, desc(batch.opensAt))
    .limit(1);
  return found;
}

/** Today's Kasir sales across batches, for the cash drawer recap. */
async function todaySales() {
  const rows = await db.query.order.findMany({
    where: {
      channel: "kasir",
      fulfillmentStatus: { ne: "cancelled" },
      createdAt: { gte: startOfTodayWib() },
    },
    columns: {
      id: true,
      invoiceNumber: true,
      customerName: true,
      paymentMethod: true,
      total: true,
      createdAt: true,
    },
    with: { items: { columns: { quantity: true } } },
    orderBy: { createdAt: "desc" },
  });
  const byMethod = new Map<string, number>();
  for (const row of rows) {
    byMethod.set(row.paymentMethod, (byMethod.get(row.paymentMethod) ?? 0) + row.total);
  }
  return {
    count: rows.length,
    total: rows.reduce((sum, row) => sum + row.total, 0),
    units: rows.reduce(
      (sum, row) => sum + row.items.reduce((units, item) => units + item.quantity, 0),
      0,
    ),
    byMethod: [...byMethod.entries()].map(([method, total]) => ({ method, total })),
    recent: rows.slice(0, 8).map((row) => ({
      id: row.id,
      invoiceNumber: row.invoiceNumber,
      customerName: row.customerName,
      paymentMethod: row.paymentMethod,
      total: row.total,
      createdAt: row.createdAt.toISOString(),
    })),
  };
}

export async function loadCashier() {
  const [current, settings, today] = await Promise.all([
    getCashierBatch(),
    getShopSettings(),
    todaySales(),
  ]);
  const paymentMethods = [CASH_PAYMENT_METHOD, ...settings.paymentMethods];
  if (!current)
    return { batch: null, brandName: settings.brandName, products: [], paymentMethods, today };

  const batchProducts = await db.query.batchProduct.findMany({
    where: { batchId: current.id, available: true },
    with: { product: true },
  });
  const ordered = await orderedQuantities(
    db,
    current.id,
    batchProducts.map(({ productId }) => productId),
  );

  return {
    batch: { id: current.id, name: current.name, status: current.status },
    brandName: settings.brandName,
    paymentMethods,
    products: batchProducts
      .sort((a, b) => a.product.sortOrder - b.product.sortOrder)
      .map(({ product, price, capacity }) => ({
        id: product.id,
        code: product.code,
        name: product.name,
        category: product.category,
        unit: product.unit,
        imageUrl: productCoverUrl(product.images),
        price: price ?? product.price,
        remaining:
          capacity === null ? null : Math.max(0, capacity - (ordered.get(product.id) ?? 0)),
      })),
    today,
  };
}

/**
 * Records a Kasir sale. Prices and totals are recomputed here; the sale is stored paid
 * (with an approved payment attempt) and picked up, with events for each step.
 *
 * - "Tunai" needs an amount received ≥ total; the change is returned and noted.
 * - Any other method means the cashier saw the money arrive (e.g. QRIS on their phone),
 *   so it is approved on the spot instead of going through "Verifikasi bayar".
 */
export async function insertCashierSale(data: CashierSaleData, actorId: string) {
  const { paymentMethods } = await getShopSettings();
  if (![CASH_PAYMENT_METHOD, ...paymentMethods].includes(data.paymentMethod)) {
    throw new Error("Metode pembayaran tidak tersedia. Periksa Pengaturan.");
  }
  const isCash = data.paymentMethod === CASH_PAYMENT_METHOD;
  const quantities = mergeQuantities(data.items);

  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      return await db.transaction(async (tx) => {
        // Lock the batch row so concurrent sales and checkouts cannot oversell capacity.
        const [lockedBatch] = await tx
          .select()
          .from(batch)
          .where(eq(batch.id, data.batchId))
          .for("update");
        if (!lockedBatch) throw new OrderError("Batch tidak ditemukan.");
        if (!(SELLABLE_STATUSES as readonly string[]).includes(lockedBatch.status)) {
          throw new OrderError(`Batch ${lockedBatch.name} tidak bisa dipakai untuk kasir.`);
        }

        const lines = await priceLines(tx, lockedBatch.id, quantities);
        const total = lines.reduce((sum, line) => sum + line.lineTotal, 0);
        const received = isCash ? (data.amountReceived ?? 0) : total;
        if (received < total) {
          throw new OrderError(
            `Uang diterima ${formatRupiah(received)} kurang dari total ${formatRupiah(total)}.`,
          );
        }
        const change = received - total;
        const now = new Date();

        const [created] = await tx
          .insert(order)
          .values({
            invoiceNumber: generateInvoiceNumber(now),
            batchId: lockedBatch.id,
            channel: "kasir",
            customerName: data.customerName || WALK_IN_NAME,
            customerPhone: data.customerPhone ?? "",
            method: "pickup",
            paymentMethod: data.paymentMethod,
            paymentStatus: "paid",
            fulfillmentStatus: "picked_up",
            subtotal: total,
            total,
            notes: data.notes || null,
            paidAt: now,
            createdById: actorId,
            createdAt: now,
          })
          .returning({
            id: order.id,
            invoiceNumber: order.invoiceNumber,
            accessToken: order.accessToken,
          });

        await tx.insert(orderItem).values(lines.map((line) => ({ ...line, orderId: created.id })));

        await tx.insert(paymentAttempt).values({
          orderId: created.id,
          attempt: 1,
          claimedAmount: total,
          claimedPaidAt: now,
          // Unique per order so the reuse check in approvePayment never matches another sale.
          customerReference: `KASIR-${created.invoiceNumber}`,
          status: "approved",
          merchantReference: `KASIR-${created.invoiceNumber}`,
          reviewNote: `Diterima di kasir · ${data.paymentMethod}.`,
          reviewedById: actorId,
          reviewedAt: now,
        });

        await tx.insert(orderEvent).values([
          {
            orderId: created.id,
            type: "created",
            toStatus: "pending",
            note: `Penjualan kasir · ${data.paymentMethod}`,
            actorId,
            createdAt: now,
          },
          {
            orderId: created.id,
            type: "payment_approved",
            fromStatus: "unpaid",
            toStatus: "paid",
            note:
              change > 0
                ? `Tunai diterima ${formatRupiah(received)} · kembalian ${formatRupiah(change)}`
                : `${data.paymentMethod} · ${formatRupiah(total)}`,
            actorId,
            createdAt: now,
          },
          {
            orderId: created.id,
            type: "fulfillment_changed",
            fromStatus: "pending",
            toStatus: "picked_up",
            note: "Diserahkan langsung di kasir.",
            actorId,
            createdAt: now,
          },
        ]);

        return {
          ...created,
          batchName: lockedBatch.name,
          customerName: data.customerName || WALK_IN_NAME,
          paymentMethod: data.paymentMethod,
          lines: lines.map(({ productName, unitPrice, quantity, lineTotal }) => ({
            productName,
            unitPrice,
            quantity,
            lineTotal,
          })),
          total,
          received,
          change,
          createdAt: now.toISOString(),
        };
      });
    } catch (error) {
      if (isUniqueViolation(error, "invoice_number")) continue;
      if (error instanceof OrderError) throw new Error(error.message);
      throw error;
    }
  }
  throw new Error("Gagal membuat nomor invoice unik. Silakan coba lagi.");
}

/** Cancels a Kasir sale made today (e.g. a mistaken entry), freeing its capacity. */
export async function voidCashierSale(orderId: string, reason: string, actorId: string) {
  return db.transaction(async (tx) => {
    const updated = await tx
      .update(order)
      .set({ fulfillmentStatus: "cancelled" })
      .where(
        and(
          eq(order.id, orderId),
          eq(order.channel, "kasir"),
          ne(order.fulfillmentStatus, "cancelled"),
          gte(order.createdAt, startOfTodayWib()),
        ),
      )
      .returning({ id: order.id, invoiceNumber: order.invoiceNumber });
    if (updated.length === 0) {
      throw new Error("Hanya penjualan kasir hari ini yang bisa dibatalkan.");
    }
    await tx.insert(orderEvent).values({
      orderId,
      type: "fulfillment_changed",
      fromStatus: "picked_up",
      toStatus: "cancelled",
      note: `Penjualan kasir dibatalkan · ${reason}`,
      actorId,
    });
    return updated[0];
  });
}
