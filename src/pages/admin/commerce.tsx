import { useEffect, useState } from "react";
import { commerce } from "../../lib/portal";
import type { Order, Product } from "../../types/commerce";
import { money } from "../../types/commerce";
const field = "rounded-lg border border-white/40 bg-white/40 px-3 py-2 text-sm";
const button =
  "rounded-lg bg-[#0891b2] px-4 py-2 text-xs text-white transition hover:bg-[#0e7490] disabled:opacity-40";
export default function CommerceAdmin() {
  const [orders, setOrders] = useState<Order[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [tab, setTab] = useState("orders");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  async function load() {
    const [orderData, productData] = await Promise.all([
      commerce<{ orders: Order[] }>({ action: "admin-orders" }),
      commerce<{ products: Product[] }>({ action: "admin-catalog" }),
    ]);
    setOrders(orderData.orders);
    setProducts(productData.products);
  }
  useEffect(() => {
    let active = true;
    Promise.all([
      commerce<{ orders: Order[] }>({ action: "admin-orders" }),
      commerce<{ products: Product[] }>({ action: "admin-catalog" }),
    ]).then(([a, b]) => {
      if (active) {
        setOrders(a.orders);
        setProducts(b.products);
      }
    }).catch((error) => {
      if (active) setError(error.message);
    });
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    if (tab !== "orders") return;
    const interval = window.setInterval(() => {
      if (document.hidden) return;
      void commerce<{ orders: Order[] }>({ action: "admin-orders" }).then(
        ({ orders }) => setOrders(orders),
      ).catch(() => {
        // Keep the current order list; the manual refresh reports errors.
      });
    }, 15000);
    return () => window.clearInterval(interval);
  }, [tab]);
  async function save(body: Record<string, unknown>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await commerce(body);
      await load();
      setNotice("Changes saved.");
    } catch (error) {
      setError(error instanceof Error ? error.message : "Unable to save");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="my-8 rounded-3xl border border-white/20 bg-white/10 p-6 text-left text-[#164e63] backdrop-blur-xl sm:p-10">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <h2 className="text-2xl font-semibold">Store management</h2>
        <button
          disabled={busy}
          className="text-xs underline"
          onClick={async () => {
            setBusy(true);
            try {
              await load();
              setError("");
            } catch (error) {
              setError(
                error instanceof Error ? error.message : "Unable to refresh",
              );
            } finally {
              setBusy(false);
            }
          }}
        >
          Refresh store
        </button>
      </div>
      <div className="mb-6 flex gap-3">
        {["orders", "catalog"].map((value) => (
          <button
            className={`${field} ${
              tab === value ? "bg-white/60 font-semibold" : ""
            }`}
            key={value}
            onClick={() => setTab(value)}
          >
            {value === "orders" ? "Customer orders" : "Product catalog"}
          </button>
        ))}
      </div>
      {error && (
        <p
          role="alert"
          className="mb-4 rounded-lg bg-red-50 p-4 text-sm text-red-800"
        >
          {error}
        </p>
      )}
      {notice && <p role="status" className="mb-4 text-sm">{notice}</p>}
      {tab === "orders" && (
        <div className="space-y-5">
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <div className="rounded-2xl bg-[#ecfccb]/70 p-4">
              <span className="text-xs">Paid orders</span>
              <strong className="mt-2 block text-2xl">
                {orders.filter((order) => order.payment_status === "paid").length}
              </strong>
            </div>
            <div className="rounded-2xl bg-[#ffedd5]/70 p-4">
              <span className="text-xs">Awaiting payment</span>
              <strong className="mt-2 block text-2xl">
                {orders.filter((order) => order.payment_status === "pending").length}
              </strong>
            </div>
            <div className="rounded-2xl bg-[#fef3c7]/70 p-4">
              <span className="text-xs">Shipping quotes needed</span>
              <strong className="mt-2 block text-2xl">
                {orders.filter((order) => order.payment_status === "quote_required").length}
              </strong>
            </div>
            <div className="rounded-2xl bg-[#cffafe]/70 p-4">
              <span className="text-xs">Paid revenue</span>
              <strong className="mt-2 block text-2xl">
                {money(
                  orders.filter((order) => order.payment_status === "paid")
                    .reduce((total, order) => total + order.total_cents, 0),
                )}
              </strong>
            </div>
          </div>
          {!orders.length && <p className="text-sm">No orders yet.</p>}
          {orders.map((order) => (
            <form
              className={`rounded-2xl border p-5 ${
                order.payment_status === "paid"
                  ? "border-[#84cc16]/40 bg-[#ecfccb]/25"
                  : "border-white/30 bg-white/25"
              }`}
              key={order.id}
              onSubmit={(event) => {
                event.preventDefault();
                const form = new FormData(event.currentTarget);
                if (order.payment_status === "quote_required") {
                  void save({
                    action: "send-shipping-quote",
                    id: order.id,
                    shipping_fee_cents: Math.round(Number(form.get("shipping_fee")) * 100),
                  });
                  return;
                }
                void save({
                  action: "fulfill",
                  id: order.id,
                  status: form.get("status"),
                  carrier: form.get("carrier"),
                  tracking_number: form.get("tracking_number"),
                  tracking_url: form.get("tracking_url"),
                });
              }}
            >
              <div className="mb-4 flex flex-wrap justify-between gap-3">
                <div>
                  <h3 className="font-semibold">
                    #{order.id.slice(0, 8).toUpperCase()} ·{" "}
                    {order.customers?.email}
                  </h3>
                  <p className="mt-2 text-xs">
                    {order.cases} cases · {order.payment_status === "quote_required" ? "custom total pending" : `${money(order.total_cents)} CAD`} ·{" "}
                    {order.payment_status}
                  </p>
                </div>
                <div className="text-right">
                  <span
                    className={`rounded-full px-3 py-1 text-[10px] font-semibold uppercase ${
                      order.payment_status === "paid"
                        ? "bg-[#84cc16]/20 text-[#3f6212]"
                        : "bg-[#fed7aa]/60"
                    }`}
                  >
                    {order.payment_status}
                  </span>
                  <small className="mt-2 block">
                    {new Date(
                      order.paid_at || order.created_at,
                    ).toLocaleDateString("en-CA")}
                  </small>
                </div>
              </div>
              <ul className="mb-4 text-xs leading-6">
                {order.items.map((item) => (
                  <li
                    className="flex justify-between gap-3"
                    key={item.product_id}
                  >
                    <span>{item.quantity} × {item.name}</span>
                    <span>{money(item.quantity * item.price_cents)}</span>
                  </li>
                ))}
              </ul>
              <div className="mb-4 border-y border-white/40 py-3 text-xs leading-6">
                <div className="flex justify-between gap-3">
                  <span>Drinks subtotal</span>
                  <span>{money(order.subtotal_cents ?? order.total_cents)}</span>
                </div>
                <div className="flex justify-between gap-3">
                  <span>Shipping</span>
                  <span>{order.shipping_fee_cents === null ? "Custom quote needed" : money(order.shipping_fee_cents)}</span>
                </div>
                {order.payment_status !== "quote_required" && (
                  <div className="flex justify-between gap-3 font-semibold">
                    <span>Total</span><span>{money(order.total_cents)}</span>
                  </div>
                )}
              </div>
              {order.shipping_details && (
                <address className="mb-4 text-xs leading-6 not-italic">
                  <strong>Ship to:</strong>{" "}
                  {order.shipping_details.name}
                  <br />
                  {Object.values(order.shipping_details.address || {}).filter(
                    Boolean,
                  ).join(", ")}
                </address>
              )}
              {order.payment_status === "paid" && (
                <div className="mb-4 flex flex-wrap gap-4 text-xs">
                  {order.stripe_payment_intent_id && (
                    <span>Payment: {order.stripe_payment_intent_id}</span>
                  )}
                  {order.hosted_invoice_url &&
                    /^https:\/\//i.test(order.hosted_invoice_url) && (
                    <a
                      className="font-semibold underline"
                      href={order.hosted_invoice_url}
                      target="_blank"
                      rel="noreferrer"
                    >
                      View invoice ↗
                    </a>
                  )}
                  {order.invoice_pdf_url &&
                    /^https:\/\//i.test(order.invoice_pdf_url) && (
                    <a
                      className="font-semibold underline"
                      href={order.invoice_pdf_url}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Download PDF ↗
                    </a>
                  )}
                </div>
              )}
              {order.payment_status === "quote_required" && (
                <div
                  className="mb-4 rounded-xl border border-[#f59e0b]/30 bg-[#fef3c7]/50 p-4"
                >
                  <p className="mb-3 text-xs leading-5">
                    Enter the custom delivery fee. The customer will receive the full total and a secure Stripe payment link by email.
                  </p>
                  <div className="flex flex-wrap items-end gap-3">
                    <label className="grid gap-2 text-xs">
                      Shipping fee (CAD)
                      <input
                        className={field}
                        name="shipping_fee"
                        type="number"
                        min="0.01"
                        max="10000"
                        step="0.01"
                        required
                      />
                    </label>
                    <button type="submit" disabled={busy} className={button}>Email payment link</button>
                  </div>
                </div>
              )}
              {order.shipping_zone === "custom" && order.payment_status === "pending" && (
                <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-[#cffafe]/60 p-3 text-xs">
                  <span>Custom shipping quote sent. The order is awaiting payment.</span>
                  <button
                    type="button"
                    disabled={busy || order.shipping_fee_cents === null}
                    className="font-semibold underline"
                    onClick={() => void save({
                      action: "send-shipping-quote",
                      id: order.id,
                      shipping_fee_cents: order.shipping_fee_cents,
                    })}
                  >
                    Resend payment link
                  </button>
                </div>
              )}
              <fieldset
                disabled={busy || order.payment_status !== "paid"}
                className="grid gap-3 disabled:opacity-50 sm:grid-cols-2"
              >
                <label className="grid gap-2 text-xs">
                  Fulfillment<select
                    className={field}
                    name="status"
                    defaultValue={order.fulfillment_status}
                  >
                    {["received", "processing", "shipped", "delivered"].map(
                      (status) => <option key={status}>{status}</option>,
                    )}
                  </select>
                </label>
                <label className="grid gap-2 text-xs">
                  Carrier<input
                    name="carrier"
                    className={field}
                    maxLength={120}
                    defaultValue={order.carrier}
                  />
                </label>
                <label className="grid gap-2 text-xs">
                  Tracking number<input
                    name="tracking_number"
                    className={field}
                    maxLength={200}
                    defaultValue={order.tracking_number}
                  />
                </label>
                <label className="grid gap-2 text-xs">
                  Tracking URL (HTTPS)<input
                    name="tracking_url"
                    className={field}
                    type="url"
                    pattern="https://.*"
                    defaultValue={order.tracking_url}
                  />
                </label>
                <button className={`${button} w-fit`}>Save shipment</button>
              </fieldset>
            </form>
          ))}
        </div>
      )}
      {tab === "catalog" && (
        <>
          <p className="mb-5 text-xs leading-6">
            Prices are per case in CAD. Placeholder products only accept Stripe
            test payments. Replace their details and turn off “Placeholder”
            before selling live.
          </p>
          <div className="grid gap-5 lg:grid-cols-2">
            {products.map((product) => (
              <form
                key={product.id}
                className="rounded-2xl border border-white/30 bg-white/25 p-5"
                onSubmit={(event) => {
                  event.preventDefault();
                  const form = new FormData(event.currentTarget);
                  void save({
                    action: "catalog-update",
                    id: product.id,
                    name: form.get("name"),
                    description: form.get("description"),
                    price_cents: Math.round(Number(form.get("price")) * 100),
                    cans_per_case: Number(form.get("cans")),
                    active: form.has("active"),
                    is_placeholder: form.has("placeholder"),
                  });
                }}
              >
                <div className="mb-4 flex items-center gap-4">
                  <img
                    src={product.image_url}
                    alt=""
                    className="size-16 object-contain"
                  />
                  <h3 className="font-semibold">{product.name}</h3>
                </div>
                <fieldset disabled={busy} className="grid gap-3">
                  <label className="grid gap-2 text-xs">
                    Name<input
                      name="name"
                      className={field}
                      defaultValue={product.name}
                      required
                      maxLength={120}
                    />
                  </label>
                  <label className="grid gap-2 text-xs">
                    Description<textarea
                      name="description"
                      className={field}
                      defaultValue={product.description}
                      maxLength={1000}
                    />
                  </label>
                  <div className="grid grid-cols-2 gap-3">
                    <label className="grid gap-2 text-xs">
                      CAD per case<input
                        name="price"
                        type="number"
                        min="0.01"
                        max="10000"
                        step="0.01"
                        className={field}
                        defaultValue={product.price_cents / 100}
                        required
                      />
                    </label>
                    <label className="grid gap-2 text-xs">
                      Cans per case<input
                        name="cans"
                        type="number"
                        min="1"
                        max="100"
                        step="1"
                        className={field}
                        defaultValue={product.cans_per_case}
                        required
                      />
                    </label>
                  </div>
                  <label className="text-xs">
                    <input
                      type="checkbox"
                      name="active"
                      defaultChecked={product.active}
                    />{" "}
                    Available to order
                  </label>
                  <label className="text-xs">
                    <input
                      type="checkbox"
                      name="placeholder"
                      defaultChecked={product.is_placeholder}
                    />{" "}
                    Placeholder / test product
                  </label>
                  <button className={`${button} w-fit`}>Save product</button>
                </fieldset>
              </form>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
