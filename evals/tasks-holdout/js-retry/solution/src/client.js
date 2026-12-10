// Client for the billing API. A transport sends one request and resolves to the response:
//   transport(req) -> Promise<{ status, headers, body }>
// where req is { method, path, headers, body } and headers use lower-case names.
import { withRetry } from "./retry.js";

export function createClient(baseTransport, retryOptions) {
  const transport = withRetry(baseTransport, retryOptions);
  return {
    async getInvoice(id) {
      const res = await transport({ method: "GET", path: `/invoices/${id}`, headers: {} });
      if (res.status !== 200) throw new Error(`getInvoice failed: ${res.status}`);
      return res.body;
    },

    async createInvoice(data, { idempotencyKey } = {}) {
      const headers = idempotencyKey ? { "idempotency-key": idempotencyKey } : {};
      const res = await transport({ method: "POST", path: "/invoices", headers, body: data });
      if (res.status !== 201) throw new Error(`createInvoice failed: ${res.status}`);
      return res.body;
    },
  };
}
