import { handleStripeWebhook } from "./index.ts";

function assert(value: unknown, message = "Assertion failed"): asserts value {
  if (!value) throw new Error(message);
}
async function signature(body: string) {
  const time = Math.floor(Date.now() / 1000);
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode("whsec_test"),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const hash = new Uint8Array(
    await crypto.subtle.sign(
      "HMAC",
      key,
      new TextEncoder().encode(String(time) + "." + body),
    ),
  );
  return "t=" + time + ",v1=" +
    Array.from(hash, (value) => value.toString(16).padStart(2, "0")).join("");
}

Deno.test("paid Stripe checkouts update orders and deliver invoices", async (t) => {
  for (
    const [key, value] of Object.entries({
      STRIPE_WEBHOOK_SECRET: "whsec_test",
      SUPABASE_URL: "https://project.example.com",
      SUPABASE_SERVICE_ROLE_KEY: "service",
      RESEND_API_KEY: "re_test",
      EMAIL_FROM: "orders@daydream.example",
      ADMIN_EMAIL: "fallback@daydream.example",
    })
  ) Deno.env.set(key, value);

  const original = globalThis.fetch;
  let applyCalls = 0;
  let eventKind = "";
  let failApply = false;
  let reservable = true;
  const invoiceEmails: Array<{
    to: string;
    subject: string;
    html: string;
    idempotencyKey: string;
  }> = [];
  const order = {
    id: "00000000-0000-0000-0000-000000000020",
    user_id: "00000000-0000-0000-0000-000000000010",
    items: [{
      product_id: "00000000-0000-0000-0000-000000000030",
      name: "Peach Daydream",
      price_cents: 3400,
      quantity: 10,
      cans_per_case: 12,
    }],
    cases: 10,
    subtotal_cents: 34000,
    shipping_fee_cents: 2000,
    total_cents: 36000,
    currency: "cad",
    payment_status: "paid",
    paid_at: "2026-11-16T16:00:00.000Z",
    stripe_payment_intent_id: "pi_test",
    hosted_invoice_url: "https://invoice.stripe.com/test",
    invoice_pdf_url: "https://pay.stripe.com/invoice/test/pdf",
    shipping_details: {
      name: "Test Customer",
      address: {
        line1: "1 Test Street",
        city: "Toronto",
        state: "ON",
        postal_code: "M5V 1A1",
        country: "CA",
      },
    },
    customers: { email: "customer@example.com" },
  };

  globalThis.fetch = async (input, init) => {
    const request = input instanceof Request
      ? input
      : new Request(String(input), init);
    const url = request.url;
    const body = await request.clone().text();
    const json = (data: unknown, status = 200) =>
      new Response(JSON.stringify(data), {
        status,
        headers: { "Content-Type": "application/json" },
      });
    if (url.includes("/rpc/apply_order_payment")) {
      applyCalls++;
      eventKind = JSON.parse(body).event_kind;
      return json(
        failApply ? { message: "DB unavailable" } : null,
        failApply ? 500 : 200,
      );
    }
    if (url.includes("/rpc/reserve_order_invoice_delivery")) {
      return json(reservable);
    }
    if (url.includes("/rpc/get_portal_admin_emails")) {
      return json([{ email: "admin-account@daydream.example" }]);
    }
    if (url.includes("/rest/v1/orders") && request.method === "GET") {
      return json(order);
    }
    if (url.includes("/rest/v1/customer_profiles")) {
      return json({ company: "Test Shop" });
    }
    if (
      url.includes("/rest/v1/order_invoice_deliveries") &&
      request.method === "PATCH"
    ) return json({});
    if (url.includes("api.resend.com")) {
      const payload = JSON.parse(body);
      invoiceEmails.push({
        to: payload.to[0],
        subject: payload.subject,
        html: payload.html,
        idempotencyKey: request.headers.get("Idempotency-Key") || "",
      });
      return json({ id: "email_test" });
    }
    throw new Error("Unexpected fetch: " + request.method + " " + url);
  };

  const event = {
    id: "evt_test",
    type: "checkout.session.completed",
    data: {
      object: {
        id: "cs_test",
        payment_status: "paid",
        amount_total: 36000,
        currency: "cad",
        payment_intent: "pi_test",
        shipping_details: order.shipping_details,
        metadata: { order_id: order.id },
      },
    },
  };
  async function call(value: unknown) {
    const body = JSON.stringify(value);
    return handleStripeWebhook(
      new Request("https://example.com", {
        method: "POST",
        headers: { "stripe-signature": await signature(body) },
        body,
      }),
    );
  }

  try {
    await t.step("unsigned requests never touch orders", async () => {
      assert(
        (await handleStripeWebhook(
          new Request("https://example.com", {
            method: "POST",
            body: JSON.stringify(event),
          }),
        )).status === 400,
      );
      assert(applyCalls === 0);
    });
    await t.step("unpaid completions do not update or email", async () => {
      const response = await call({
        ...event,
        data: { object: { ...event.data.object, payment_status: "unpaid" } },
      });
      assert(response.status === 200);
      assert(applyCalls === 0 && invoiceEmails.length === 0);
    });
    await t.step("paid sessions email customer and administrator", async () => {
      assert((await call(event)).status === 200);
      assert(eventKind === "paid");
      assert(invoiceEmails.length === 2);
      assert(
        invoiceEmails.some((email) => email.to === "customer@example.com"),
      );
      assert(
        invoiceEmails.some((email) =>
          email.to === "admin-account@daydream.example"
        ),
      );
      assert(
        !invoiceEmails.some((email) =>
          email.to === "fallback@daydream.example"
        ),
      );
      assert(
        invoiceEmails.every((email) => email.html.includes("Peach Daydream")),
      );
      assert(invoiceEmails.every((email) => email.html.includes("$360.00")));
      assert(
        invoiceEmails.every((email) => email.idempotencyKey.includes(order.id)),
      );
    });
    await t.step("claimed deliveries are not sent twice", async () => {
      reservable = false;
      assert((await call(event)).status === 200);
      assert(invoiceEmails.length === 2);
      reservable = true;
    });
    await t.step(
      "expired sessions update without sending invoices",
      async () => {
        const before = invoiceEmails.length;
        assert(
          (await call({
            ...event,
            id: "evt_expired",
            type: "checkout.session.expired",
          }))
            .status === 200,
        );
        assert(eventKind === "expired" && invoiceEmails.length === before);
      },
    );
    await t.step("database failures tell Stripe to retry", async () => {
      failApply = true;
      assert((await call({ ...event, id: "evt_retry" })).status === 500);
    });
  } finally {
    globalThis.fetch = original;
  }
});
