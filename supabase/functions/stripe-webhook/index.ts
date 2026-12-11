import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";
import {
  requiredEnv,
  stripeRequest,
  verifyStripeSignature,
} from "../_shared/commerce.ts";

type OrderItem = {
  name: string;
  price_cents: number;
  quantity: number;
  cans_per_case: number;
};
type PaidOrder = {
  id: string;
  user_id: string;
  items: OrderItem[];
  cases: number;
  subtotal_cents: number;
  shipping_fee_cents: number | null;
  total_cents: number;
  paid_at: string;
  stripe_payment_intent_id: string | null;
  hosted_invoice_url: string | null;
  invoice_pdf_url: string | null;
  shipping_details: {
    name?: string;
    address?: Record<string, string | null>;
  } | null;
  customers: { email: string } | Array<{ email: string }> | null;
};

function escapeHtml(value: unknown) {
  return String(value ?? "").replace(
    /[&<>"']/g,
    (character) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[character]!,
  );
}
function money(cents: number) {
  return new Intl.NumberFormat("en-CA", {
    style: "currency",
    currency: "CAD",
  }).format(cents / 100);
}
function invoiceNumber(orderId: string) {
  return "DD-" + orderId.slice(0, 8).toUpperCase();
}
function customerEmail(order: PaidOrder) {
  const customer = Array.isArray(order.customers)
    ? order.customers[0]
    : order.customers;
  if (!customer?.email) throw new Error("Order customer email is missing");
  return customer.email;
}
function addressText(order: PaidOrder) {
  const address = order.shipping_details?.address;
  if (!address) return "No shipping address recorded";
  return [
    address.line1,
    address.line2,
    address.city,
    address.state,
    address.postal_code,
    address.country,
  ].filter(Boolean).join(", ");
}
function invoiceEmail(
  order: PaidOrder,
  company: string,
  recipient: "customer" | "admin",
) {
  const number = invoiceNumber(order.id);
  const email = customerEmail(order);
  const rows = order.items.map((item) => {
    const lineTotal = item.price_cents * item.quantity;
    return {
      html: '<tr><td style="padding:10px;border-bottom:1px solid #d9eef0">' +
        escapeHtml(item.name) + "<br><small>" + item.cans_per_case +
        ' cans per case</small></td><td style="padding:10px;border-bottom:1px solid #d9eef0;text-align:center">' +
        item.quantity +
        '</td><td style="padding:10px;border-bottom:1px solid #d9eef0;text-align:right">' +
        money(item.price_cents) +
        '</td><td style="padding:10px;border-bottom:1px solid #d9eef0;text-align:right">' +
        money(lineTotal) + "</td></tr>",
      text: item.quantity + " cases x " + item.name + " at " +
        money(item.price_cents) + " = " + money(lineTotal),
    };
  });
  const hostedLink = order.hosted_invoice_url &&
      /^https:\/\//i.test(order.hosted_invoice_url)
    ? '<p><a href="' + escapeHtml(order.hosted_invoice_url) +
      '">View Stripe invoice</a></p>'
    : "";
  const pdfLink = order.invoice_pdf_url &&
      /^https:\/\//i.test(order.invoice_pdf_url)
    ? '<p><a href="' + escapeHtml(order.invoice_pdf_url) +
      '">Download invoice PDF</a></p>'
    : "";
  const admin = recipient === "admin";
  const subject = admin
    ? "New paid order " + number + " - " + money(order.total_cents)
    : "Your Daydream invoice " + number;
  const intro = admin
    ? "<p>A customer payment has succeeded. The order is ready for fulfillment in the admin app.</p>"
    : "<p>Thank you for your order. Your payment was successful.</p>";
  const paidDate = new Date(order.paid_at).toLocaleDateString("en-CA", {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "America/Toronto",
  });
  const customer = company
    ? escapeHtml(company) + " (" + escapeHtml(email) + ")"
    : escapeHtml(email);
  const html =
    '<div style="font-family:Arial,sans-serif;color:#164e63;max-width:680px;margin:auto">' +
    "<h1>Daydream Drinks</h1><h2>Invoice " + number + "</h2>" + intro +
    "<p><strong>Paid:</strong> " + escapeHtml(paidDate) + "</p>" +
    "<p><strong>Customer:</strong> " + customer + "</p>" +
    "<p><strong>Ship to:</strong> " +
    escapeHtml(order.shipping_details?.name || "") + "<br>" +
    escapeHtml(addressText(order)) + "</p>" +
    '<table style="width:100%;border-collapse:collapse"><thead><tr>' +
    '<th style="padding:10px;text-align:left">Drink</th><th>Cases</th>' +
    '<th style="padding:10px;text-align:right">Per case</th>' +
    '<th style="padding:10px;text-align:right">Amount</th></tr></thead><tbody>' +
    rows.map((row) => row.html).join("") +
    '</tbody><tfoot><tr><td colspan="3" style="padding:10px;text-align:right">Drinks subtotal</td>' +
    '<td style="padding:10px;text-align:right">' + money(order.subtotal_cents) +
    '</td></tr><tr><td colspan="3" style="padding:10px;text-align:right">Shipping</td>' +
    '<td style="padding:10px;text-align:right">' + money(order.shipping_fee_cents || 0) +
    '</td></tr><tr><td colspan="3" style="padding:14px;text-align:right"><strong>Total CAD</strong></td>' +
    '<td style="padding:14px;text-align:right"><strong>' + money(order.total_cents) +
    "</strong></td></tr></tfoot></table>" +
    "<p><strong>Payment reference:</strong> " +
    escapeHtml(order.stripe_payment_intent_id || "Stripe Checkout") +
    "</p>" + hostedLink + pdfLink + "</div>";
  const text = [
    "Daydream Drinks - Invoice " + number,
    admin
      ? "A customer payment succeeded and is ready for fulfillment."
      : "Thank you. Your payment was successful.",
    "Paid: " + paidDate,
    "Customer: " + (company ? company + " (" + email + ")" : email),
    "Ship to: " + (order.shipping_details?.name || "") + ", " +
    addressText(order),
    ...rows.map((row) => row.text),
    "Drinks subtotal: " + money(order.subtotal_cents),
    "Shipping: " + money(order.shipping_fee_cents || 0),
    "Total CAD: " + money(order.total_cents),
    "Payment reference: " +
    (order.stripe_payment_intent_id || "Stripe Checkout"),
    order.hosted_invoice_url
      ? "View Stripe invoice: " + order.hosted_invoice_url
      : "",
    order.invoice_pdf_url
      ? "Download invoice PDF: " + order.invoice_pdf_url
      : "",
  ].filter(Boolean).join("\n");
  return { subject, html, text };
}

async function deliverInvoice(
  db: SupabaseClient,
  order: PaidOrder,
  company: string,
  recipient: "customer" | "admin",
  recipientEmails: string[],
) {
  if (!recipientEmails.length) {
    throw new Error("Invoice recipient email is missing");
  }
  const { data: reserved, error: reserveError } = await db.rpc(
    "reserve_order_invoice_delivery",
    { paid_order_id: order.id, delivery_recipient: recipient },
  );
  if (reserveError) throw reserveError;
  if (!reserved) return;
  try {
    const email = invoiceEmail(order, company, recipient);
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + requiredEnv("RESEND_API_KEY"),
        "Content-Type": "application/json",
        "Idempotency-Key": "order-" + order.id + "-" + recipient + "-invoice",
      },
      body: JSON.stringify({
        from: requiredEnv("EMAIL_FROM"),
        to: recipientEmails,
        subject: email.subject,
        html: email.html,
        text: email.text,
      }),
    });
    if (!response.ok) {
      throw new Error("Invoice delivery failed (" + response.status + ")");
    }
    const { error } = await db.from("order_invoice_deliveries").update({
      sent_at: new Date().toISOString(),
      reserved_at: null,
      last_error: null,
    }).eq("order_id", order.id).eq("recipient", recipient).is("sent_at", null);
    if (error) throw error;
  } catch (error) {
    await db.from("order_invoice_deliveries").update({
      reserved_at: null,
      last_error: "Invoice delivery failed",
    }).eq("order_id", order.id).eq("recipient", recipient).is("sent_at", null);
    throw error;
  }
}

async function deliverOrderInvoices(
  db: SupabaseClient,
  orderId: string,
) {
  const { data: order, error: orderError } = await db.from("orders").select(
    "*,customers(email)",
  ).eq("id", orderId).single();
  if (orderError) throw orderError;
  const { data: profile, error: profileError } = await db.from(
    "customer_profiles",
  ).select("company").eq("user_id", order.user_id).maybeSingle();
  if (profileError) throw profileError;
  const { data: admins, error: adminError } = await db.rpc(
    "get_portal_admin_emails",
  );
  if (adminError) throw adminError;
  const adminEmails = (admins || [])
    .map((admin: { email?: string }) => admin.email?.trim().toLowerCase())
    .filter((email: string | undefined): email is string => Boolean(email));
  if (!adminEmails.length) {
    const fallback = Deno.env.get("ADMIN_EMAIL")?.trim().toLowerCase();
    if (fallback) adminEmails.push(fallback);
  }
  const deliveries = await Promise.allSettled([
    deliverInvoice(
      db,
      order as PaidOrder,
      profile?.company || "",
      "customer",
      [customerEmail(order as PaidOrder)],
    ),
    deliverInvoice(
      db,
      order as PaidOrder,
      profile?.company || "",
      "admin",
      adminEmails,
    ),
  ]);
  const failed = deliveries.find(
    (result): result is PromiseRejectedResult => result.status === "rejected",
  );
  if (failed) throw failed.reason;
}
export async function handleStripeWebhook(req: Request) {
  if (req.method !== "POST") {
    return new Response("Method not allowed", { status: 405 });
  }
  const raw = await req.text();
  if (raw.length > 1000000) {
    return new Response("Payload too large", { status: 413 });
  }
  if (
    !await verifyStripeSignature(
      raw,
      req.headers.get("stripe-signature"),
      requiredEnv("STRIPE_WEBHOOK_SECRET"),
    )
  ) return new Response("Invalid signature", { status: 400 });
  try {
    const event = JSON.parse(raw);
    if (
      !["checkout.session.completed", "checkout.session.expired"].includes(
        event.type,
      )
    ) return new Response("Ignored");
    const session = event.data.object;
    if (
      event.type === "checkout.session.completed" &&
      session.payment_status !== "paid"
    ) return new Response("Awaiting payment");
    if (!session.metadata?.order_id) return new Response("Unrelated checkout");
    const db = createClient(
      requiredEnv("SUPABASE_URL"),
      requiredEnv("SUPABASE_SERVICE_ROLE_KEY"),
      { auth: { persistSession: false } },
    );
    const paid = event.type === "checkout.session.completed";
    const { error } = await db.rpc("apply_order_payment", {
      event_id: event.id,
      order_id: session.metadata.order_id,
      session_id: session.id,
      amount: session.amount_total,
      payment_currency: session.currency,
      payment_intent: session.payment_intent || null,
      shipping: session.shipping_details ||
        session.collected_information?.shipping_details || null,
      event_kind: paid ? "paid" : "expired",
    });
    if (error) throw error;
    if (paid) {
      const invoiceId = typeof session.invoice === "string"
        ? session.invoice
        : session.invoice?.id;
      if (invoiceId) {
        const invoice = await stripeRequest(
          "invoices/" + encodeURIComponent(invoiceId),
        );
        const { error: invoiceError } = await db.from("orders").update({
          stripe_invoice_id: invoice.id,
          hosted_invoice_url: invoice.hosted_invoice_url || null,
          invoice_pdf_url: invoice.invoice_pdf || null,
          updated_at: new Date().toISOString(),
        }).eq("id", session.metadata.order_id);
        if (invoiceError) throw invoiceError;
      }
      await deliverOrderInvoices(db, session.metadata.order_id);
    }
    return new Response("OK");
  } catch {
    console.error("Stripe event or invoice delivery could not be completed");
    return new Response("Unable to process event", { status: 500 });
  }
}
if (import.meta.main) Deno.serve(handleStripeWebhook);
