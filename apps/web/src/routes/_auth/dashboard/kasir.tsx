import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { Camera, CloudUpload, Minus, Plus, Printer, Search, Trash2, X } from "lucide-react";
import {
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";

import { AdminPage, BatchStatusPill, PageHeading } from "@/components/admin/admin-page";
import { CameraCapture } from "@/components/admin/camera-capture";
import { CompactMetric } from "@/components/admin/metric-card";
import { fieldErrors, serverErrorMessage } from "@/components/admin/orders/form-errors";
import {
  type CashierData,
  type CashierSale,
  type CashierSaleInput,
  cashierSaleSchema,
  createCashierSale,
  getCashier,
  voidCashierSaleFn,
} from "@/functions/cashier";
import { MAX_MANUAL_PROOF_BYTES, attachManualProof } from "@/functions/orders";
import { formatDayMonth, formatRupiah, formatTime } from "@/lib/format";
import { CASH_PAYMENT_METHOD } from "@/lib/orders";
import { PLACEHOLDER_IMAGE } from "@/lib/product-images";

export const Route = createFileRoute("/_auth/dashboard/kasir")({
  head: () => ({
    meta: [{ title: "Kasir · ubeloom" }],
  }),
  loader: () => getCashier(),
  component: CashierComponent,
});

type Product = CashierData["products"][number];
type CategoryFilter = "semua" | Product["category"];

const categoryTabs: { key: CategoryFilter; label: string }[] = [
  { key: "semua", label: "Semua" },
  { key: "camilan", label: "Camilan" },
  { key: "minuman", label: "Minuman" },
];

const batchStatusLabels = {
  draft: "DRAF",
  open: "DIBUKA",
  closed: "DITUTUP",
  archived: "DIARSIPKAN",
} as const;

const cardClassName = "flex flex-col rounded-xl border border-ube-line bg-white";
const inputClassName =
  // 16px text below `sm` keeps iOS Safari from zooming into focused inputs.
  "h-11 w-full rounded-lg border border-ube-line bg-surface px-3 text-base text-ink outline-none transition-colors focus:border-ube-pop sm:h-10 sm:text-sm";
const labelClassName = "text-xs font-bold text-plum";
const fieldErrorClassName = "text-xs font-semibold text-[#b42318]";

/** Bills a customer is likely to hand over for this total: next round sums above it. */
function quickCashOptions(total: number) {
  if (total <= 0) return [];
  const options = new Set<number>([total]);
  for (const step of [5_000, 10_000, 50_000, 100_000]) {
    const rounded = Math.ceil(total / step) * step;
    if (rounded > total) options.add(rounded);
  }
  return [...options].sort((a, b) => a - b).slice(0, 4);
}

function CashierComponent() {
  const data = Route.useLoaderData();
  const router = useRouter();
  const searchRef = useRef<HTMLInputElement>(null);
  const cartRef = useRef<HTMLDivElement>(null);
  /** Whether the cart column is on screen; the mobile cart bar hides while it is. */
  const [cartInView, setCartInView] = useState(false);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<CategoryFilter>("semua");
  const [cart, setCart] = useState<{ id: string; quantity: number }[]>([]);
  const [paymentMethod, setPaymentMethod] = useState(CASH_PAYMENT_METHOD);
  const [cashInput, setCashInput] = useState("");
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [notes, setNotes] = useState("");
  /** Optional proof of a non-cash payment, e.g. a QRIS or transfer screenshot. */
  const [proof, setProof] = useState<File>();
  const [cameraOpen, setCameraOpen] = useState(false);
  const captureInputRef = useRef<HTMLInputElement>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [receipt, setReceipt] = useState<CashierSale & { proofAttached: boolean }>();

  const productsById = useMemo(
    () => new Map(data.products.map((product) => [product.id, product])),
    [data.products],
  );
  const visibleProducts = data.products.filter((product) => {
    const term = query.trim().toLowerCase();
    return (
      (category === "semua" || product.category === category) &&
      (!term ||
        product.name.toLowerCase().includes(term) ||
        product.code.toLowerCase().includes(term))
    );
  });

  const lines = cart.flatMap(({ id, quantity }) => {
    const product = productsById.get(id);
    return product ? [{ product, quantity, total: product.price * quantity }] : [];
  });
  const total = lines.reduce((sum, line) => sum + line.total, 0);
  const units = lines.reduce((sum, line) => sum + line.quantity, 0);
  const isCash = paymentMethod === CASH_PAYMENT_METHOD;
  const cash = cashInput ? Number(cashInput) : null;
  const change = cash !== null ? cash - total : null;
  const canSell = data.batch !== null && lines.length > 0 && (!isCash || (cash ?? 0) >= total);

  const pickProof = (file: File | undefined) => {
    setProof(file);
    setErrors(({ proof: _proof, ...rest }) => rest);
  };
  const closeCamera = useCallback(() => setCameraOpen(false), []);
  const cameraUnavailable = useCallback((message: string) => {
    setCameraOpen(false);
    toast.error(`${message} Gunakan Unggah file.`);
  }, []);

  const quantityOf = (id: string) => cart.find((item) => item.id === id)?.quantity ?? 0;

  const changeQuantity = (product: Product, delta: number) => {
    const next = quantityOf(product.id) + delta;
    if (delta > 0 && product.remaining !== null && next > product.remaining) {
      toast.error(
        product.remaining > 0
          ? `Stok ${product.name} tinggal ${product.remaining}.`
          : `${product.name} sudah habis.`,
      );
      return;
    }
    setReceipt(undefined);
    setCart((current) =>
      next <= 0
        ? current.filter((item) => item.id !== product.id)
        : current.some((item) => item.id === product.id)
          ? current.map((item) => (item.id === product.id ? { ...item, quantity: next } : item))
          : [...current, { id: product.id, quantity: next }],
    );
  };

  const resetSale = () => {
    setCart([]);
    setCashInput("");
    setCustomerName("");
    setCustomerPhone("");
    setNotes("");
    setProof(undefined);
    setErrors({});
    setPaymentMethod(CASH_PAYMENT_METHOD);
  };

  const startNewSale = () => {
    setReceipt(undefined);
    resetSale();
    searchRef.current?.focus();
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!data.batch || submitting) return;
    const input: CashierSaleInput = {
      batchId: data.batch.id,
      items: cart.map(({ id, quantity }) => ({ productId: id, quantity })),
      paymentMethod,
      amountReceived: isCash ? cash : null,
      customerName: customerName.trim() || undefined,
      customerPhone: customerPhone.trim() || undefined,
      notes: notes.trim() || undefined,
    };
    const parsed = cashierSaleSchema.safeParse(input);
    if (!parsed.success) {
      const next = fieldErrors(parsed.error);
      setErrors(next);
      toast.error(Object.values(next)[0] ?? "Periksa kembali transaksi.");
      return;
    }
    if (isCash && (cash ?? 0) < total) {
      setErrors({ amountReceived: "Uang diterima kurang dari total." });
      return;
    }
    const proofFile = isCash ? undefined : proof;
    if (proofFile && proofFile.size > MAX_MANUAL_PROOF_BYTES) {
      setErrors({ proof: "Bukti bayar maksimal 10 MB." });
      return;
    }
    setErrors({});
    setSubmitting(true);
    try {
      const sale = await createCashierSale({ data: input });
      let proofAttached = false;
      if (proofFile) {
        const upload = new FormData();
        upload.set("orderId", sale.id);
        upload.set("file", proofFile);
        // The sale is already recorded; a failed upload must not look like a failed sale.
        proofAttached = await attachManualProof({ data: upload })
          .then(() => true)
          .catch((error: unknown) => {
            toast.error(`Bukti gagal diunggah: ${serverErrorMessage(error)}`);
            return false;
          });
      }
      setReceipt({ ...sale, proofAttached });
      resetSale();
      toast.success(`Transaksi ${sale.invoiceNumber} lunas.`);
      await router.invalidate();
    } catch (error) {
      const message = serverErrorMessage(error);
      setErrors({ form: message });
      toast.error(message);
    } finally {
      setSubmitting(false);
    }
  };

  const voidSale = async (sale: CashierData["today"]["recent"][number]) => {
    const reason = window.prompt(
      `Batalkan ${sale.invoiceNumber} (${formatRupiah(sale.total)})? Tulis alasannya:`,
    );
    if (reason === null) return;
    try {
      await voidCashierSaleFn({ data: { orderId: sale.id, reason } });
      toast.success(`Transaksi ${sale.invoiceNumber} dibatalkan.`);
      if (receipt?.id === sale.id) setReceipt(undefined);
      await router.invalidate();
    } catch (error) {
      toast.error(serverErrorMessage(error));
    }
  };

  const cashTotal = data.today.byMethod.find(({ method }) => method === CASH_PAYMENT_METHOD);

  useEffect(() => {
    const node = cartRef.current;
    if (!node) return;
    const observer = new IntersectionObserver(([entry]) => setCartInView(entry.isIntersecting), {
      // Count the cart as visible only once its top part (total and payment) is on screen.
      rootMargin: "0px 0px -35% 0px",
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const scrollToCart = () =>
    cartRef.current?.scrollIntoView({
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
      block: "start",
    });

  const showCartBar = !receipt && lines.length > 0 && !cartInView;

  return (
    <AdminPage
      className={`bg-surface print:bg-white print:p-0 ${showCartBar ? "pb-28 lg:pb-7" : ""}`}
    >
      <div className="print:hidden">
        <PageHeading
          eyebrow="UBELOOM  /  ADMIN  /  KASIR"
          title="Kasir"
          description="Jual langsung di stand atau saat pickup. Transaksi langsung lunas dan ditandai Kasir, terpisah dari pesanan web."
          actions={
            data.batch ? (
              <BatchStatusPill
                label={`BATCH ${data.batch.name.toUpperCase()} · ${batchStatusLabels[data.batch.status]}`}
              />
            ) : undefined
          }
        />
      </div>

      {!data.batch && (
        <p
          role="status"
          className="rounded-[10px] bg-[#fff1d3] px-3.5 py-3 text-sm font-bold text-[#855814] print:hidden"
        >
          Belum ada batch yang dibuka atau ditutup. Buka batch di Batch & produk untuk mulai
          berjualan.
        </p>
      )}

      {/* Phones get a one-line recap so the products stay near the top of the screen. */}
      <p className="flex flex-wrap gap-x-3 gap-y-1 rounded-[10px] border border-ube-line bg-white px-3.5 py-2.5 text-[13px] text-plum sm:hidden print:hidden">
        <span>
          Hari ini <b className="text-deep-ube">{data.today.count} transaksi</b>
        </span>
        <span>
          Total <b className="text-deep-ube">{formatRupiah(data.today.total)}</b>
        </span>
        <span>
          Tunai <b className="text-deep-ube">{formatRupiah(cashTotal?.total ?? 0)}</b>
        </span>
      </p>

      <div className="hidden gap-2.5 sm:grid sm:grid-cols-3 print:hidden">
        <CompactMetric
          label="TRANSAKSI HARI INI"
          value={String(data.today.count)}
          detail={`${data.today.units} item terjual`}
        />
        <CompactMetric
          label="PENJUALAN HARI INI"
          value={formatRupiah(data.today.total)}
          detail={
            data.today.byMethod.length > 0
              ? data.today.byMethod
                  .map(({ method, total: sum }) => `${method} ${formatRupiah(sum)}`)
                  .join(" · ")
              : "Belum ada transaksi"
          }
        />
        <CompactMetric
          label="TUNAI DI LACI"
          value={formatRupiah(cashTotal?.total ?? 0)}
          detail="Uang tunai masuk hari ini, di luar modal awal"
        />
      </div>

      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_380px] print:block">
        <section
          aria-labelledby="products-heading"
          className={`${cardClassName} gap-3.5 p-4 print:hidden`}
        >
          <h2 id="products-heading" className="sr-only">
            Produk
          </h2>
          <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
            <label className="relative flex-1">
              <span className="sr-only">Cari produk</span>
              <Search
                aria-hidden
                className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-plum"
              />
              <input
                ref={searchRef}
                type="search"
                value={query}
                placeholder="Cari produk atau kode"
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== "Enter") return;
                  event.preventDefault();
                  const [first] = visibleProducts;
                  if (first) changeQuantity(first, 1);
                }}
                className={`${inputClassName} pl-9`}
              />
            </label>
            <div role="tablist" aria-label="Kategori" className="flex gap-1.5">
              {categoryTabs.map(({ key, label }) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={category === key}
                  onClick={() => setCategory(key)}
                  className={`rounded-full px-3.5 py-3 text-[13px]/none font-bold transition-colors sm:py-[9px] ${category === key ? "bg-deep-ube text-vanilla" : "bg-vanilla text-deep-ube hover:bg-lilac/60"}`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {visibleProducts.length === 0 ? (
            <p className="py-10 text-center text-sm text-plum">
              {data.products.length === 0
                ? "Belum ada produk tersedia di batch ini."
                : "Tidak ada produk yang cocok."}
            </p>
          ) : (
            <ul className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-2.5">
              {visibleProducts.map((product) => {
                const inCart = quantityOf(product.id);
                const soldOut = product.remaining === 0;
                return (
                  <li key={product.id}>
                    <button
                      type="button"
                      disabled={soldOut}
                      onClick={() => changeQuantity(product, 1)}
                      aria-label={`Tambah ${product.name}, ${formatRupiah(product.price)}`}
                      className={`relative flex w-full flex-col overflow-hidden rounded-[10px] border text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${inCart > 0 ? "border-deep-ube bg-[#fbf1f8]" : "border-ube-line bg-surface hover:border-ube-pop"}`}
                    >
                      <ProductThumb src={product.imageUrl} />
                      <span className="flex flex-col gap-1 p-2.5">
                        <span className="line-clamp-2 text-[13px]/[1.3] font-bold text-ink">
                          {product.name}
                        </span>
                        <span className="text-sm font-extrabold text-deep-ube">
                          {formatRupiah(product.price)}
                        </span>
                        <span className="text-[11px] font-semibold text-plum">
                          {soldOut
                            ? "Habis"
                            : product.remaining === null
                              ? `per ${product.unit}`
                              : `Sisa ${product.remaining} ${product.unit}`}
                        </span>
                      </span>
                      {inCart > 0 && (
                        <span className="absolute top-2 right-2 flex size-7 items-center justify-center rounded-full bg-deep-ube text-xs font-extrabold text-vanilla">
                          {inCart}
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <div ref={cartRef} className="flex scroll-mt-24 flex-col gap-3.5 lg:sticky lg:top-5">
          {receipt ? (
            <Receipt sale={receipt} brandName={data.brandName} onNewSale={startNewSale} />
          ) : (
            <form
              noValidate
              onSubmit={submit}
              aria-labelledby="cart-heading"
              className={`${cardClassName} gap-3.5 p-4 print:hidden`}
            >
              <div className="flex items-center justify-between gap-2">
                <h2 id="cart-heading" className="text-[15px] font-extrabold text-ink">
                  Keranjang{units > 0 ? ` · ${units} item` : ""}
                </h2>
                {lines.length > 0 && (
                  <button
                    type="button"
                    onClick={resetSale}
                    className="flex items-center gap-1 text-xs font-bold text-plum transition-colors hover:text-deep-ube"
                  >
                    <Trash2 aria-hidden className="size-3.5" />
                    Kosongkan
                  </button>
                )}
              </div>

              {lines.length === 0 ? (
                <p className="rounded-lg bg-vanilla px-3 py-6 text-center text-sm text-plum">
                  Ketuk produk untuk menambahkannya.
                </p>
              ) : (
                <ul aria-label="Isi keranjang" className="flex flex-col divide-y divide-ube-line">
                  {lines.map(({ product, quantity, total: lineTotal }) => (
                    <li key={product.id} className="flex items-center gap-2.5 py-2.5 text-[13px]">
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="line-clamp-2 font-bold text-ink sm:truncate">
                          {product.name}
                        </span>
                        <span className="text-xs text-plum">
                          {formatRupiah(product.price)}
                          {/* Phones show the line total here; the right column is too narrow. */}
                          <b className="text-ink sm:hidden"> · {formatRupiah(lineTotal)}</b>
                        </span>
                      </span>
                      <span className="flex items-center gap-1.5">
                        <QuantityButton
                          label={`Kurangi ${product.name}`}
                          onClick={() => changeQuantity(product, -1)}
                        >
                          <Minus aria-hidden className="size-3.5" />
                        </QuantityButton>
                        <span className="w-6 text-center font-bold text-ink">{quantity}</span>
                        <QuantityButton
                          label={`Tambah ${product.name}`}
                          disabled={product.remaining !== null && quantity >= product.remaining}
                          onClick={() => changeQuantity(product, 1)}
                        >
                          <Plus aria-hidden className="size-3.5" />
                        </QuantityButton>
                      </span>
                      <span className="hidden w-[86px] text-right font-bold text-ink sm:block">
                        {formatRupiah(lineTotal)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              <FieldError message={errors.items} />

              <div className="flex items-center justify-between rounded-[9px] bg-vanilla px-3.5 py-3">
                <p className="text-sm font-bold text-ink">Total</p>
                <p className="text-[22px] font-extrabold text-deep-ube">{formatRupiah(total)}</p>
              </div>

              <fieldset className="flex flex-col gap-2">
                <legend className={`${labelClassName} mb-2`}>Metode pembayaran</legend>
                <div className="flex flex-wrap gap-1.5">
                  {data.paymentMethods.map((method) => (
                    <button
                      key={method}
                      type="button"
                      aria-pressed={paymentMethod === method}
                      onClick={() => setPaymentMethod(method)}
                      className={`min-h-11 rounded-lg border px-3.5 py-2 text-sm font-bold transition-colors sm:min-h-0 sm:text-[13px] ${paymentMethod === method ? "border-deep-ube bg-deep-ube text-vanilla" : "border-ube-line bg-surface text-deep-ube hover:border-ube-pop"}`}
                    >
                      {method}
                    </button>
                  ))}
                </div>
              </fieldset>

              {isCash ? (
                <div className="flex flex-col gap-2">
                  <label htmlFor="cash-received" className={labelClassName}>
                    Uang diterima
                  </label>
                  <input
                    id="cash-received"
                    inputMode="numeric"
                    autoComplete="off"
                    value={cash === null ? "" : formatRupiah(cash)}
                    placeholder="Rp 0"
                    aria-invalid={Boolean(errors.amountReceived)}
                    onChange={(event) => setCashInput(event.target.value.replace(/\D/g, ""))}
                    className={`${inputClassName} h-11 text-base font-bold`}
                  />
                  <div className="flex flex-wrap gap-1.5">
                    {quickCashOptions(total).map((amount) => (
                      <button
                        key={amount}
                        type="button"
                        onClick={() => setCashInput(String(amount))}
                        className="rounded-full bg-vanilla px-3.5 py-2.5 text-[13px] font-bold text-deep-ube sm:px-3 sm:py-1.5 sm:text-xs transition-colors hover:bg-lilac/60"
                      >
                        {amount === total ? "Uang pas" : formatRupiah(amount)}
                      </button>
                    ))}
                  </div>
                  <FieldError message={errors.amountReceived} />
                  <p
                    aria-live="polite"
                    className={`flex items-center justify-between rounded-lg px-3 py-2.5 text-sm font-bold ${change !== null && change < 0 ? "bg-[#fdecea] text-[#b42318]" : "bg-[#eef7ee] text-[#1d6b34]"}`}
                  >
                    <span>{change !== null && change < 0 ? "Kurang" : "Kembalian"}</span>
                    <span className="text-base font-extrabold">
                      {formatRupiah(Math.abs(change ?? 0))}
                    </span>
                  </p>
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  <p className="rounded-lg bg-[#fff1d3] px-3 py-2.5 text-xs font-semibold text-[#855814]">
                    Pastikan dana {paymentMethod} sudah masuk sebelum menyimpan. Transaksi langsung
                    dicatat lunas tanpa antrean verifikasi.
                  </p>
                  <p id="proof-label" className={labelClassName}>
                    Bukti bayar (opsional)
                  </p>
                  {proof ? (
                    <ProofPreview file={proof} onRemove={() => setProof(undefined)} />
                  ) : (
                    <div className="grid grid-cols-2 gap-2">
                      <label className="flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-ube-line bg-surface px-3 py-3 text-[13px] font-bold text-ink transition-colors focus-within:border-ube-pop hover:border-ube-pop">
                        <CloudUpload aria-hidden className="size-4 shrink-0 text-ube-pop" />
                        Unggah file
                        <input
                          type="file"
                          aria-labelledby="proof-label"
                          accept="image/png,image/jpeg,application/pdf"
                          onChange={(event) => pickProof(event.target.files?.[0])}
                          className="sr-only"
                        />
                      </label>
                      <button
                        type="button"
                        onClick={() => {
                          // Phones and tablets open their camera app directly; desktops get
                          // an in-page viewfinder for the webcam.
                          if (window.matchMedia("(pointer: coarse)").matches) {
                            captureInputRef.current?.click();
                          } else {
                            setCameraOpen(true);
                          }
                        }}
                        className="flex items-center justify-center gap-2 rounded-lg border border-dashed border-ube-line bg-surface px-3 py-3 text-[13px] font-bold text-ink transition-colors hover:border-ube-pop"
                      >
                        <Camera aria-hidden className="size-4 shrink-0 text-ube-pop" />
                        Ambil foto
                      </button>
                      <input
                        ref={captureInputRef}
                        type="file"
                        accept="image/*"
                        capture="environment"
                        tabIndex={-1}
                        aria-hidden
                        onChange={(event) => pickProof(event.target.files?.[0])}
                        className="sr-only"
                      />
                    </div>
                  )}
                  <p className="text-[11px] text-plum">PNG, JPG atau PDF · maks. 10 MB</p>
                  <FieldError message={errors.proof} />
                </div>
              )}

              <details className="group rounded-lg border border-ube-line px-3 py-2.5">
                <summary className="cursor-pointer text-xs font-bold text-plum">
                  Data pelanggan & catatan (opsional)
                </summary>
                <div className="mt-2.5 flex flex-col gap-2.5">
                  <label className="flex flex-col gap-1">
                    <span className={labelClassName}>Nama</span>
                    <input
                      value={customerName}
                      autoComplete="off"
                      placeholder="Pelanggan kasir"
                      onChange={(event) => setCustomerName(event.target.value)}
                      className={inputClassName}
                    />
                    <FieldError message={errors.customerName} />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className={labelClassName}>Nomor WhatsApp</span>
                    <input
                      type="tel"
                      inputMode="tel"
                      autoComplete="off"
                      value={customerPhone}
                      placeholder="0812 3456 7890"
                      aria-invalid={Boolean(errors.customerPhone)}
                      onChange={(event) => setCustomerPhone(event.target.value)}
                      className={inputClassName}
                    />
                    <FieldError message={errors.customerPhone} />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className={labelClassName}>Catatan</span>
                    <input
                      value={notes}
                      autoComplete="off"
                      onChange={(event) => setNotes(event.target.value)}
                      className={inputClassName}
                    />
                    <FieldError message={errors.notes} />
                  </label>
                </div>
              </details>

              {errors.form && (
                <p role="alert" className={fieldErrorClassName}>
                  {errors.form}
                </p>
              )}
              <button
                type="submit"
                disabled={!canSell || submitting}
                className="h-12 rounded-[10px] bg-deep-ube text-sm font-extrabold text-white transition-colors hover:bg-ube-pop disabled:cursor-not-allowed disabled:opacity-60"
              >
                {submitting ? "Menyimpan…" : `Bayar ${formatRupiah(total)}`}
              </button>
            </form>
          )}
        </div>
      </div>

      {cameraOpen && (
        <CameraCapture
          onCapture={(file) => {
            pickProof(file);
            setCameraOpen(false);
          }}
          onClose={closeCamera}
          onUnavailable={cameraUnavailable}
        />
      )}

      <section
        aria-labelledby="recent-heading"
        className={`${cardClassName} gap-2 p-4 print:hidden`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="recent-heading" className="text-[15px] font-extrabold text-ink">
            Transaksi kasir hari ini
          </h2>
          <Link
            to="/dashboard/pesanan"
            search={{ channel: "kasir" }}
            className="text-xs font-bold text-deep-ube transition-colors hover:text-ube-pop"
          >
            Lihat semua di Pesanan →
          </Link>
        </div>
        {data.today.recent.length === 0 ? (
          <p className="py-4 text-sm text-plum">Belum ada transaksi hari ini.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-ube-line">
            {data.today.recent.map((sale) => (
              <li
                key={sale.id}
                className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-0.5 py-2.5 sm:grid-cols-[auto_minmax(0,1fr)_auto_auto_auto]"
              >
                <span className="truncate font-data text-xs font-bold text-deep-ube">
                  {sale.invoiceNumber}
                </span>
                <span className="text-right text-[13px] font-bold text-ink sm:order-4 sm:w-[96px]">
                  {formatRupiah(sale.total)}
                </span>
                <span className="truncate text-xs text-plum sm:order-2 sm:text-[13px] sm:text-ink">
                  {formatTime(sale.createdAt)} · {sale.customerName}
                </span>
                <span className="hidden text-xs font-semibold text-plum sm:order-3 sm:block">
                  {sale.paymentMethod}
                </span>
                <span className="flex items-center justify-end gap-3 sm:order-5">
                  <span className="text-xs font-semibold text-plum sm:hidden">
                    {sale.paymentMethod}
                  </span>
                  <button
                    type="button"
                    onClick={() => voidSale(sale)}
                    className="-my-2 py-2 text-xs font-bold text-[#b42318] transition-colors hover:underline"
                  >
                    Batalkan
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
      {showCartBar && (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-ube-line bg-white/95 px-4 pt-3 pb-[max(12px,env(safe-area-inset-bottom))] shadow-[0_-4px_16px_#321d2d14] backdrop-blur lg:hidden print:hidden">
          <button
            type="button"
            onClick={scrollToCart}
            className="flex h-12 w-full items-center justify-between gap-3 rounded-[10px] bg-deep-ube px-4 text-white transition-colors hover:bg-ube-pop"
          >
            <span className="text-sm font-bold">
              {units} item · {formatRupiah(total)}
            </span>
            <span className="text-sm font-extrabold">Bayar →</span>
          </button>
        </div>
      )}
    </AdminPage>
  );
}

function Receipt({
  sale,
  brandName,
  onNewSale,
}: {
  sale: CashierSale & { proofAttached: boolean };
  brandName: string;
  onNewSale: () => void;
}) {
  const sectionRef = useRef<HTMLElement>(null);
  const newSaleRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // Below `lg` the receipt sits under the product grid: bring it on screen.
    if (!window.matchMedia("(min-width: 64rem)").matches) {
      sectionRef.current?.scrollIntoView({ block: "start" });
    }
    newSaleRef.current?.focus({ preventScroll: true });
  }, []);

  return (
    <section
      ref={sectionRef}
      aria-labelledby="receipt-heading"
      className="flex scroll-mt-24 flex-col gap-3.5"
    >
      <article className="mx-auto flex w-full max-w-[340px] flex-col gap-3 rounded-[6px] bg-white p-5 font-data text-xs text-ink shadow-[0_4px_16px_#321d2d18] print:max-w-[58mm] print:p-0 print:shadow-none">
        <header className="flex flex-col items-center gap-0.5 text-center">
          <h2 id="receipt-heading" className="font-wordmark text-base font-extrabold">
            {brandName}
          </h2>
          <p>Struk penjualan kasir</p>
          <p>
            {formatDayMonth(sale.createdAt)} · {formatTime(sale.createdAt)} WIB
          </p>
          <p className="font-bold break-all">{sale.invoiceNumber}</p>
        </header>
        <hr className="border-dashed border-ink/40" />
        <ul className="flex flex-col gap-1.5">
          {sale.lines.map((line) => (
            <li key={line.productName} className="flex flex-col">
              <span>{line.productName}</span>
              <span className="flex justify-between">
                <span>
                  {line.quantity} × {formatRupiah(line.unitPrice)}
                </span>
                <span>{formatRupiah(line.lineTotal)}</span>
              </span>
            </li>
          ))}
        </ul>
        <hr className="border-dashed border-ink/40" />
        <dl className="flex flex-col gap-1">
          <ReceiptRow label="TOTAL" value={formatRupiah(sale.total)} strong />
          <ReceiptRow label={sale.paymentMethod} value={formatRupiah(sale.received)} />
          {sale.change > 0 && <ReceiptRow label="Kembalian" value={formatRupiah(sale.change)} />}
        </dl>
        <hr className="border-dashed border-ink/40" />
        <p className="text-center">
          {sale.customerName} · LUNAS
          <br />
          Terima kasih!
        </p>
      </article>

      {sale.proofAttached && (
        <p className="text-center text-xs font-semibold text-plum print:hidden">
          Bukti bayar terlampir · lihat di Pesanan
        </p>
      )}
      {sale.change > 0 && (
        <p className="rounded-lg bg-[#eef7ee] px-3 py-3 text-center text-sm font-bold text-[#1d6b34] print:hidden">
          Kembalian {formatRupiah(sale.change)}
        </p>
      )}
      <div className="grid grid-cols-2 gap-2 print:hidden">
        <button
          type="button"
          onClick={() => window.print()}
          className="flex h-11 items-center justify-center gap-1.5 rounded-[10px] border border-deep-ube text-sm font-bold text-deep-ube transition-colors hover:bg-vanilla"
        >
          <Printer aria-hidden className="size-4" />
          Cetak struk
        </button>
        <button
          ref={newSaleRef}
          type="button"
          onClick={onNewSale}
          className="h-11 rounded-[10px] bg-deep-ube text-sm font-extrabold text-white transition-colors hover:bg-ube-pop"
        >
          Transaksi baru
        </button>
      </div>
    </section>
  );
}

/** Chosen proof file: a thumbnail for photos, the file name for PDFs. */
function ProofPreview({ file, onRemove }: { file: File; onRemove: () => void }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!file.type.startsWith("image/")) return;
    const objectUrl = URL.createObjectURL(file);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [file]);

  return (
    <div className="flex items-center gap-2.5 rounded-lg border border-ube-line bg-vanilla p-2">
      {url ? (
        <img src={url} alt="Pratinjau bukti bayar" className="size-14 rounded-md object-cover" />
      ) : (
        <span className="flex size-14 items-center justify-center rounded-md bg-white text-xs font-bold text-plum">
          PDF
        </span>
      )}
      <span className="min-w-0 flex-1 truncate text-[13px] font-bold text-ink">{file.name}</span>
      <button
        type="button"
        aria-label="Hapus bukti bayar"
        onClick={onRemove}
        className="flex size-10 items-center justify-center rounded-full text-plum transition-colors hover:bg-lilac/60 hover:text-deep-ube sm:size-8"
      >
        <X aria-hidden className="size-4" />
      </button>
    </div>
  );
}

/** Product photo that falls back to the logo when it is missing or fails to load. */
function ProductThumb({ src }: { src: string }) {
  const [failed, setFailed] = useState(false);
  return (
    <img
      src={failed ? PLACEHOLDER_IMAGE : src}
      alt=""
      loading="lazy"
      // A load error during SSR fires before hydration, so also check the element once mounted.
      ref={(node) => {
        if (node && node.complete && node.naturalWidth === 0 && !failed) setFailed(true);
      }}
      onError={() => setFailed(true)}
      className={`aspect-[4/3] w-full bg-vanilla ${failed ? "object-contain p-4" : "object-cover"}`}
    />
  );
}

function ReceiptRow({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={`flex justify-between gap-2 ${strong ? "text-sm font-bold" : ""}`}>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function FieldError({ message }: { message?: string }) {
  if (!message) return null;
  return <span className={fieldErrorClassName}>{message}</span>;
}

function QuantityButton({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="flex size-10 items-center justify-center rounded-full border border-ube-line text-deep-ube transition-colors hover:bg-vanilla disabled:opacity-40 sm:size-8"
    >
      {children}
    </button>
  );
}
