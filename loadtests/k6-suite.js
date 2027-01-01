/**
 * k6 Load Testing Suite (S1 Menu Read Storm + S3 Idempotency Burst):
 *   BASE_URL=http://localhost:3000 SLUG=saffron-courtyard TABLE_ID=T01 SIG=... k6 run loadtests/k6-suite.js
 * Optional overrides for custom venues: ITEM_ID=... ITEM_PRICE=... CUSTOMER_NAME=... CUSTOMER_PHONE=...
 */
import http from "k6/http";
import { check, sleep } from "k6";

const BASE = __ENV.BASE_URL || "http://localhost:3000";
const SLUG = __ENV.SLUG || "saffron-courtyard";
const TABLE_ID = __ENV.TABLE_ID || "T01";
const SIG = __ENV.SIG || "";
const ITEM_ID = __ENV.ITEM_ID || "ITM-301";
const ITEM_PRICE = Number(__ENV.ITEM_PRICE || 95);
const CUSTOMER_NAME = __ENV.CUSTOMER_NAME || "Load Test Guest";
const CUSTOMER_PHONE = __ENV.CUSTOMER_PHONE || "9811000001";

export const options = {
  scenarios: {
    s1_menu_read_storm: {
      executor: "constant-vus",
      vus: 100,
      duration: "30s",
      exec: "menuReadStorm",
    },
    s3_idempotency_burst: {
      executor: "shared-iterations",
      vus: 10,
      iterations: 10,
      startTime: "32s",
      exec: "idempotencyBurst",
    },
  },
  thresholds: {
    http_req_failed: ["rate<0.02"],
    http_req_duration: ["p(95)<300"],
  },
};

export function menuReadStorm() {
  const res = http.get(`${BASE}/api/r/${SLUG}/bootstrap?tableId=${TABLE_ID}&sig=${SIG}`);
  check(res, { "bootstrap 200": (r) => r.status === 200 });
  sleep(0.2);
}

export function idempotencyBurst() {
  const fixedKey = __ENV.IDEMPOTENCY_KEY || "11111111-1111-4111-8111-111111111111";
  const payload = JSON.stringify({
    tableId: TABLE_ID,
    sig: SIG,
    customerName: CUSTOMER_NAME,
    customerPhone: CUSTOMER_PHONE,
    paymentPreference: "counter",
    items: [
      {
        itemId: ITEM_ID,
        qty: 1,
        selectedModifierIds: [],
        clientUnitPrice: ITEM_PRICE,
        note: "",
      },
    ],
  });
  const res = http.post(`${BASE}/api/r/${SLUG}/orders`, payload, {
    headers: { "Content-Type": "application/json", "Idempotency-Key": fixedKey },
  });
  check(res, { "order created idempotently": (r) => r.status === 201 });
}
