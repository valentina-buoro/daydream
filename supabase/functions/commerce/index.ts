import { createClient } from "npm:@supabase/supabase-js@2";
import { cors, requiredEnv, stripeRequest } from "../_shared/commerce.ts";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function text(value: unknown, max: number) {
  if (typeof value !== "string" || value.length > max) {
    throw new Error("Invalid profile or shipment details");
  }
  return value.trim();
}
function shippingDetails(value: unknown) {
  if (!value || typeof value !== "object") return null;
  const candidate = value as Record<string, unknown>;
  if (!candidate.address || typeof candidate.address !== "object") return null;
  const address = candidate.address as Record<string, unknown>;
  try {
    const result = {
      name: text(candidate.name, 120),
      address: {
        line1: text(address.line1, 200),
        line2: text(address.line2 || "", 200),
        city: text(address.city, 120),
        state: text(address.state, 2).toUpperCase(),
        postal_code: text(address.postal_code, 7).toUpperCase(),
        country: text(address.country, 2).toUpperCase(),
      },
    };
    if (
      !result.name || !result.address.line1 || !result.address.city ||
      !/^[A-Z]{2}$/.test(result.address.state) ||
      !/^[A-Z]\d[A-Z][ -]?\d[A-Z]\d$/.test(result.address.postal_code) ||
      result.address.country !== "CA"
    ) return null;
    return result;
  } catch {
    return null;
  }
}
type CheckoutOrder = {
  id: string;
  user_id: string;
  checkout_origin: string;
  items: Array<{
    name: string;
    price_cents: number;
    quantity: number;
    cans_per_case: number;
    is_placeholder: boolean;
  }>;
  shipping_fee_cents: number | null;
};
function checkoutParameters(order: CheckoutOrder, email: string) {
  const params = new URLSearchParams({
    mode: "payment",
    customer_email: email,
    success_url: `${order.checkout_origin}/account/orders?checkout=success`,
    cancel_url: `${order.checkout_origin}/account/orders?checkout=cancelled`,
    "metadata[order_id]": order.id,
    "metadata[user_id]": order.user_id,
    client_reference_id: order.id,
    "payment_method_types[0]": "card",
    "invoice_creation[enabled]": "true",
  });
  order.items.forEach((item, index) => {
    params.set(`line_items[${index}][quantity]`, String(item.quantity));
    params.set(`line_items[${index}][price_data][currency]`, "cad");
    params.set(
      `line_items[${index}][price_data][unit_amount]`,
      String(item.price_cents),
    );
    params.set(
      `line_items[${index}][price_data][product_data][name]`,
      `${item.name} · ${item.cans_per_case} cans / case`,
    );
  });
  if (order.shipping_fee_cents) {
    const index = order.items.length;
    params.set(`line_items[${index}][quantity]`, "1");
    params.set(`line_items[${index}][price_data][currency]`, "cad");
    params.set(
      `line_items[${index}][price_data][unit_amount]`,
      String(order.shipping_fee_cents),
    );
    params.set(
      `line_items[${index}][price_data][product_data][name]`,
      "Delivery",
    );
  }
  return params;
}
function orderCustomerEmail(order: { customers?: { email?: string } | Array<{ email?: string }> }) {
  const customer = Array.isArray(order.customers)
    ? order.customers[0]
    : order.customers;
  return customer?.email?.trim();
}
async function emailShippingQuote(
  email: string,
  orderId: string,
  shippingFeeCents: number,
  totalCents: number,
  checkoutUrl: string,
) {
  const money = (cents: number) => new Intl.NumberFormat("en-CA", {
    style: "currency",
    currency: "CAD",
  }).format(cents / 100);
  const reference = orderId.slice(0, 8).toUpperCase();
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${requiredEnv("RESEND_API_KEY")}`,
      "Content-Type": "application/json",
      "Idempotency-Key": `shipping-quote-${orderId}-${crypto.randomUUID()}`,
    },
    body: JSON.stringify({
      from: requiredEnv("EMAIL_FROM"),
      to: [email],
      subject: `Your Daydream shipping quote · Order ${reference}`,
      html: `<div style="font-family:Arial,sans-serif;color:#164e63;max-width:620px;margin:auto"><h1>Daydream Drinks</h1><p>Your custom delivery fee is <strong>${money(shippingFeeCents)}</strong>.</p><p>Your order total is <strong>${money(totalCents)} CAD</strong>.</p><p><a href="${checkoutUrl}" style="display:inline-block;background:#0891b2;color:white;padding:12px 18px;border-radius:8px;text-decoration:none">Pay securely with Stripe</a></p><p>Order ${reference}</p></div>`,
      text: `Your custom Daydream delivery fee is ${money(shippingFeeCents)}. Order total: ${money(totalCents)} CAD. Pay securely with Stripe: ${checkoutUrl}`,
    }),
  });
  if (!response.ok) throw new Error("Shipping quote email could not be sent");
}
export async function handleCommerce(req: Request): Promise<Response> {
  const boundary = cors(req);
  const respond = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: boundary.headers });
  if (!boundary.permitted) {
    return respond({ error: "Origin not permitted" }, 403);
  }
  if (req.method === "OPTIONS") return respond({ ok: true });
  if (req.method !== "POST") {
    return respond({ error: "Method not allowed" }, 405);
  }
  try {
    const db = createClient(
      requiredEnv("SUPABASE_URL"),
      requiredEnv("SUPABASE_SERVICE_ROLE_KEY"),
      { auth: { persistSession: false, autoRefreshToken: false } },
    );
    const token = req.headers.get("authorization")?.replace(/^Bearer /i, "");
    if (!token) return respond({ error: "Sign in required" }, 401);
    const { data: { user }, error: authError } = await db.auth.getUser(token);
    if (authError || !user) return respond({ error: "Sign in required" }, 401);
    const raw = await req.text();
    if (raw.length > 20000) return respond({ error: "Request too large" }, 413);
    let payload;
    try {
      payload = JSON.parse(raw);
    } catch {
      return respond({ error: "Invalid JSON" }, 400);
    }
    if (!payload || typeof payload !== "object") {
      return respond({ error: "Invalid request" }, 400);
    }
    const { action } = payload;
    const isAdminAction = [
      "admin-orders",
      "fulfill",
      "catalog-update",
      "admin-catalog",
      "send-shipping-quote",
    ].includes(action);
    const { data: membership, error: membershipError } = await db.from(
      isAdminAction ? "portal_admins" : "customers",
    ).select("user_id").eq("user_id", user.id).maybeSingle();
    if (membershipError) throw membershipError;
    if (!membership) {
      return respond({
        error: isAdminAction
          ? "Administrator access required"
          : "Approved customer access required",
      }, 403);
    }
    if (action === "dashboard") {
      const results = await Promise.all([
        db.from("products").select("*").eq("active", true).order("name"),
        db.from("orders").select("*").eq("user_id", user.id).order(
          "created_at",
          { ascending: false },
        ).limit(100),
        db.from("customer_profiles").select("*").eq("user_id", user.id)
          .maybeSingle(),
      ]);
      for (const result of results) if (result.error) throw result.error;
      let profile = results[2].data;
      if (!profile) {
        const { data: request, error } = await db.from("customer_requests")
          .select("name,company,details").eq("email", user.email!).eq(
            "status",
            "approved",
          ).order("created_at", { ascending: false }).limit(1).maybeSingle();
        if (error) throw error;
        profile = {
          full_name: request?.name || "",
          company: request?.company || "",
          phone: request?.details?.phone || "",
        };
      }
      return respond({
        products: results[0].data,
        orders: results[1].data,
        profile: { ...profile, email: user.email },
      });
    }
    if (action === "profile") {
      const { error } = await db.from("customer_profiles").upsert({
        user_id: user.id,
        full_name: text(payload.full_name, 120),
        company: text(payload.company, 160),
        phone: text(payload.phone, 100),
        updated_at: new Date().toISOString(),
      });
      if (error) throw error;
      return respond({ ok: true });
    }
    if (action === "checkout") {
      if (
        !uuid.test(payload.request_key) || !Array.isArray(payload.cart) ||
        !payload.cart.length || payload.cart.length > 50
      ) return respond({ error: "Invalid cart" }, 400);
      if (
        payload.cart.some((item: { product_id?: string; quantity?: number }) =>
          !item || !uuid.test(item.product_id || "") ||
          typeof item.quantity !== "number" ||
          !Number.isSafeInteger(item.quantity) || item.quantity < 1 ||
          item.quantity > 1000
        )
      ) {
        return respond({
          error: "Enter whole case quantities between 1 and 1000",
        }, 400);
      }
      const shipping = shippingDetails(payload.shipping);
      if (!shipping) {
        return respond({ error: "Enter a complete Canadian shipping address" }, 400);
      }
      const { data: order, error } = await db.rpc("create_customer_order", {
        customer_id: user.id,
        request_key: payload.request_key,
        cart: payload.cart,
        customer_origin: boundary.origin,
        customer_shipping: shipping,
      });
      if (error) return respond({ error: error.message }, 400);
      if (order.payment_status === "quote_required") {
        return respond({ quote_required: true, order_id: order.id });
      }
      if (order.payment_status !== "pending") {
        return respond({
          error:
            "This checkout is already paid or expired. Refresh your orders.",
        }, 409);
      }
      if (
        order.items.some((item: { is_placeholder: boolean }) =>
          item.is_placeholder
        ) && !requiredEnv("STRIPE_SECRET_KEY").startsWith("sk_test_")
      ) {
        return respond({
          error:
            "Placeholder drinks require a Stripe test key. Configure real products before accepting live payments.",
        }, 400);
      }
      const params = checkoutParameters(order, user.email!);
      // Existing sessions are retrieved, keeping retries stable even if the browser origin changes.
      const session = order.stripe_session_id
        ? await stripeRequest(`checkout/sessions/${order.stripe_session_id}`)
        : await stripeRequest("checkout/sessions", params, order.id);
      if (session.status !== "open" || !session.url) {
        return respond({
          error: "Checkout is complete or expired. Refresh your orders.",
        }, 409);
      }
      const { error: saveError } = await db.from("orders").update({
        stripe_session_id: session.id,
        updated_at: new Date().toISOString(),
      }).eq("id", order.id);
      if (saveError) throw saveError;
      return respond({ url: session.url, order_id: order.id });
    }
    if (action === "admin-orders") {
      const { data, error } = await db.from("orders").select(
        "*,customers(email)",
      ).order("created_at", { ascending: false }).limit(200);
      if (error) throw error;
      return respond({ orders: data });
    }
    if (action === "send-shipping-quote") {
      if (
        !uuid.test(payload.id) || !Number.isSafeInteger(payload.shipping_fee_cents) ||
        payload.shipping_fee_cents < 1 || payload.shipping_fee_cents > 1000000
      ) return respond({ error: "Enter a shipping fee between $0.01 and $10,000" }, 400);
      const { data: order, error } = await db.from("orders").select(
        "*,customers(email)",
      ).eq("id", payload.id).single();
      if (error) throw error;
      if (
        order.shipping_zone !== "custom" ||
        !["quote_required", "pending"].includes(order.payment_status)
      ) return respond({ error: "This order is not awaiting a custom quote" }, 409);
      if (
        order.payment_status === "pending" &&
        order.shipping_fee_cents !== payload.shipping_fee_cents
      ) return respond({ error: "A payment link already exists for a different shipping fee" }, 409);
      if (
        order.items.some((item: { is_placeholder: boolean }) => item.is_placeholder) &&
        !requiredEnv("STRIPE_SECRET_KEY").startsWith("sk_test_")
      ) return respond({ error: "Placeholder drinks require a Stripe test key" }, 400);
      const email = orderCustomerEmail(order);
      if (!email) return respond({ error: "Customer email is missing" }, 400);
      const quotedOrder = {
        ...order,
        total_cents: order.subtotal_cents + payload.shipping_fee_cents,
        shipping_fee_cents: payload.shipping_fee_cents,
      };
      const params = checkoutParameters(quotedOrder, email);
      const session = order.stripe_session_id
        ? await stripeRequest(`checkout/sessions/${order.stripe_session_id}`)
        : await stripeRequest(
          "checkout/sessions",
          params,
          `${order.id}-shipping-${payload.shipping_fee_cents}`,
        );
      if (session.status !== "open" || !session.url) {
        return respond({ error: "The payment link has expired. Contact support to create a new order." }, 409);
      }
      const { error: updateError } = await db.from("orders").update({
        shipping_fee_cents: payload.shipping_fee_cents,
        total_cents: quotedOrder.total_cents,
        payment_status: "pending",
        stripe_session_id: session.id,
        updated_at: new Date().toISOString(),
      }).eq("id", order.id).in("payment_status", ["quote_required", "pending"]);
      if (updateError) throw updateError;
      await emailShippingQuote(
        email,
        order.id,
        payload.shipping_fee_cents,
        quotedOrder.total_cents,
        session.url,
      );
      return respond({ ok: true });
    }
    if (action === "fulfill") {
      if (
        !uuid.test(payload.id) ||
        !["received", "processing", "shipped", "delivered"].includes(
          payload.status,
        )
      ) return respond({ error: "Invalid fulfillment update" }, 400);
      const tracking = text(payload.tracking_url || "", 2000);
      if (tracking && new URL(tracking).protocol !== "https:") {
        return respond({ error: "Tracking links must use HTTPS" }, 400);
      }
      const { data, error } = await db.from("orders").update({
        fulfillment_status: payload.status,
        carrier: text(payload.carrier || "", 120),
        tracking_number: text(payload.tracking_number || "", 200),
        tracking_url: tracking,
        updated_at: new Date().toISOString(),
      }).eq("id", payload.id).eq("payment_status", "paid").select("id")
        .maybeSingle();
      if (error) throw error;
      if (!data) {
        return respond({ error: "Only paid orders can be fulfilled" }, 409);
      }
      return respond({ ok: true });
    }
    if (action === "admin-catalog") {
      const { data, error } = await db.from("products").select("*").order(
        "name",
      );
      if (error) throw error;
      return respond({ products: data });
    }
    if (action === "catalog-update") {
      if (
        !uuid.test(payload.id) || !Number.isInteger(payload.price_cents) ||
        payload.price_cents < 1 || payload.price_cents > 1000000 ||
        !Number.isInteger(payload.cans_per_case) || payload.cans_per_case < 1 ||
        payload.cans_per_case > 100 || typeof payload.active !== "boolean" ||
        typeof payload.is_placeholder !== "boolean"
      ) return respond({ error: "Invalid product values" }, 400);
      const name = text(payload.name, 120);
      if (!name) return respond({ error: "Product name is required" }, 400);
      const { error } = await db.from("products").update({
        name,
        description: text(payload.description, 1000),
        price_cents: payload.price_cents,
        cans_per_case: payload.cans_per_case,
        active: payload.active,
        is_placeholder: payload.is_placeholder,
      }).eq("id", payload.id);
      if (error) throw error;
      return respond({ ok: true });
    }
    return respond({ error: "Unknown action" }, 400);
  } catch (error) {
    console.error(
      "Commerce operation failed",
      error instanceof Error ? error.message : "Database operation failed",
    );
    return respond({
      error: "Unable to complete this request. Please try again.",
    }, 500);
  }
}
if (import.meta.main) Deno.serve(handleCommerce);
