import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { requireAuthMiddleware } from "@/middleware/auth";

import { insertCashierSale, loadCashier, voidCashierSale } from "./cashier.server";
import { orderItemsSchema, phoneSchema } from "./orders";

export const cashierSaleSchema = z.object({
  batchId: z.string().min(1, "Batch tidak ditemukan."),
  items: orderItemsSchema,
  /** "Tunai" or one of the methods from Pengaturan; checked on the server. */
  paymentMethod: z
    .string("Pilih metode pembayaran.")
    .trim()
    .min(1, "Pilih metode pembayaran.")
    .max(60),
  /** Cash handed over by the customer; required for "Tunai", ignored otherwise. */
  amountReceived: z
    .number()
    .int("Nominal harus bilangan bulat.")
    .min(0, "Nominal tidak boleh negatif.")
    .max(1_000_000_000, "Nominal terlalu besar.")
    .nullable(),
  /** Optional for walk-in customers; send undefined when left blank. */
  customerName: z.string().trim().max(100, "Nama pelanggan maksimal 100 karakter.").optional(),
  customerPhone: phoneSchema.optional(),
  notes: z.string().trim().max(300, "Catatan maksimal 300 karakter.").optional(),
});

export type CashierSaleInput = z.input<typeof cashierSaleSchema>;
export type CashierSaleData = z.output<typeof cashierSaleSchema>;

/** Sellable products of the current batch, payment methods and today's Kasir recap. */
export const getCashier = createServerFn({ method: "GET" })
  .middleware([requireAuthMiddleware])
  .handler(() => loadCashier());

export type CashierData = Awaited<ReturnType<typeof getCashier>>;

/** Records a paid, handed-over Kasir sale; see `insertCashierSale`. */
export const createCashierSale = createServerFn({ method: "POST" })
  .middleware([requireAuthMiddleware])
  .validator(cashierSaleSchema)
  .handler(({ data, context }) => insertCashierSale(data, context.session.user.id));

export type CashierSale = Awaited<ReturnType<typeof createCashierSale>>;

/** Cancels one of today's Kasir sales, e.g. an entry made by mistake. */
export const voidCashierSaleFn = createServerFn({ method: "POST" })
  .middleware([requireAuthMiddleware])
  .validator(
    z.object({
      orderId: z.string().min(1),
      reason: z
        .string("Isi alasan pembatalan.")
        .trim()
        .min(3, "Isi alasan pembatalan.")
        .max(200, "Alasan maksimal 200 karakter."),
    }),
  )
  .handler(({ data, context }) =>
    voidCashierSale(data.orderId, data.reason, context.session.user.id),
  );
