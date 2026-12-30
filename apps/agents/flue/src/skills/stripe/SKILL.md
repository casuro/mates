---
name: stripe
description: The Stripe dashboard in the browser - looking up a customer, a payment, a subscription or an invoice, checking why a charge failed, and reading revenue for a period - for any task about a payment, a refund, a customer's billing, a subscription, or revenue.
---

# Stripe

`https://dashboard.stripe.com/` in your Chrome, as the owner. Reading is free. Refunds, cancellations, subscription changes and anything that moves money are the owner's to approve and, ideally, to click.

## Where things are

- Search: the bar at the top finds customers by name or email, payments by amount or id, invoices by number
- Payments: `https://dashboard.stripe.com/payments`; filter by status (succeeded, failed, refunded) and date
- Customers: `https://dashboard.stripe.com/customers`; a customer page shows subscriptions, invoices and payment methods
- Subscriptions and invoices have their own tabs under Billing
- Test mode is a toggle at the top: check which mode is on before reporting numbers

## Looking something up

Find the customer or payment, open it, and report the amount, date, status, what it was for, and the payment method's last four digits. For a failed payment, the decline reason is on the payment page under the timeline.

## Revenue for a period

Use the Home page's overview with the date range set, or the Payments list filtered to succeeded and the dates. Say which you used and whether refunds are netted.

## Changing anything

Refund, cancel, pause, change a plan, resend an invoice: say exactly what and how much, wait for the owner's yes, then do that one thing and confirm with the id. If the owner prefers to click it themselves, describe where.

## Pitfalls

- Live and test data look identical; confirm the mode.
- Amounts are shown in the settlement currency; say the currency.
- A sign-in or a two-step prompt is for the owner: ask them to sign in on your screen.
